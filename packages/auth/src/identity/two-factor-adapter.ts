// @chartwarden/auth · identity — encrypting Better Auth adapter decorator (M2, ADR-0034 §1, §3).
//
// Wraps the Drizzle adapter so the `twoFactor` model's `secret` + `backupCodes` are sealed on write and opened on read — at-rest
// encryption Better Auth's plugin doesn't do itself. Every OTHER method + model passes through untouched (spread of `inner`). The
// decorator operates on Better Auth MODEL field names (`secret`/`backupCodes`); the Drizzle field-map (in createIdentityAuth)
// routes those to M1's `secret_encrypted`/`backup_codes_encrypted` columns.
//
// WHAT IT SEALS WITH. The 2FA key set (active key + retired list, two-factor-key-set.ts) and the scheme `TWO_FACTOR_SEAL_SCHEME`
// (`legacy` by default: the old format, so an older release still reads every row; `ring`: the shared 0x80 envelope bound to the
// owning USER and the FIELD, two-factor-ring-seal.ts). READS always understand both formats, so a rotation can start with the
// default and the switch to `ring` is a separate, later step.
//
// WHICH USER. A ring value is bound to the user that owns the row, so every path has to know it: `create` has it in the data;
// `findOne`/`findMany` read it off the returned row; `update`/`incrementOne` resolve it from a `userId` condition or by reading
// the row they are about to change (Better Auth updates by row id). Under `ring`, a write that cannot name its user is REFUSED,
// never sealed under a guess, and a ring row that carries no user id is refused on read; an update that matches no row writes
// nothing and returns null, as it always did. The LEGACY format binds no user, so under the default scheme no lookup is made and
// nothing is refused for want of one: the default behaves exactly as it did before the key ring.
//
// RE-SEAL ON A SUCCESSFUL VERIFICATION. Better Auth's sign-in verification ends, on success, with exactly one write to the row:
// `update({ failedVerificationCount: 0, lockedUntil: null })` (`resetTwoFactorFailures`, for TOTP, a backup code and OTP). That
// write is the signal. When the scheme is `ring` the decorator then rewrites any legacy value, or value sealed under another key,
// under the ACTIVE key. It runs in the same request, never fails the sign-in (any error is reported and swallowed), and is a
// compare-and-set on the stored ciphertexts: if a concurrent request already moved the row the write matches nothing and the
// miss is reported. Run again on a current row it writes nothing. If the vendor changes that signal the re-seal simply stops
// firing (rows stay readable, only the migration stalls); the auth-live lane asserts it against the real plugin.
//
// SECURITY: it must cover EVERY twoFactor read/write path — a missed one would store/return plaintext. The covered paths are
// create/update/updateMany/incrementOne (write) + findOne/findMany (read); delete/deleteMany/count/consumeOne carry no secret
// payload. The live lane asserts ciphertext-at-rest (ADR-0034 §4).
//
// incrementOne matters since better-auth 1.7: /two-factor/verify-backup-code redeems a code with a compare-and-swap,
// `where backupCodes = <what findOne returned>` + `set backupCodes = <new list>`. That where-value is the opened plaintext, but
// the column holds ciphertext (a fresh seal never equals it — random IV), so the swap is made against the STORED ciphertext
// after checking it opens to the plaintext sent.
import type { TwoFactorKeySet, TwoFactorSealScheme } from "./two-factor-key-set";
import {
  type TwoFactorField,
  TwoFactorOpenError,
  type TwoFactorResealEvent,
  classifyTwoFactorValue,
  openTwoFactorValue,
  resealTwoFactorValue,
  sealTwoFactorValue,
} from "./two-factor-ring-seal";

const MODEL = "twoFactor";

/** Better Auth's model field name, and the name the sealed field is bound under. */
const FIELDS: readonly (readonly [modelField: "secret" | "backupCodes", field: TwoFactorField])[] =
  [
    ["secret", "secret"],
    ["backupCodes", "backup_codes"],
  ];

interface WhereClause {
  readonly field: string;
  readonly value: unknown;
  readonly operator?: string;
  readonly [k: string]: unknown;
}

type Row = Record<string, unknown>;

/** Minimal slice of Better Auth's adapter the decorator touches; the rest passes through via spread. */
export interface EncryptableAdapter {
  create(data: {
    model: string;
    data: Record<string, unknown>;
    [k: string]: unknown;
  }): Promise<Record<string, unknown>>;
  update(data: {
    model: string;
    update: Record<string, unknown>;
    [k: string]: unknown;
  }): Promise<Record<string, unknown> | null>;
  updateMany(data: {
    model: string;
    update: Record<string, unknown>;
    [k: string]: unknown;
  }): Promise<number>;
  /** Better Auth ≥ 1.7's atomic compare-and-swap; absent on an adapter that predates it. */
  incrementOne?(data: {
    model: string;
    where: { field: string; value: unknown; [k: string]: unknown }[];
    set?: Record<string, unknown>;
    [k: string]: unknown;
  }): Promise<Record<string, unknown> | null>;
  findOne(data: { model: string; [k: string]: unknown }): Promise<Record<string, unknown> | null>;
  findMany(data: { model: string; [k: string]: unknown }): Promise<Record<string, unknown>[]>;
  [k: string]: unknown;
}

export type { TwoFactorResealEvent };

export interface TwoFactorEncryptionConfig {
  /** Called LAZILY (memoized by the caller) on the first twoFactor operation, so constructing the auth instance never needs the key. */
  readonly keySet: () => TwoFactorKeySet;
  /** Which format NEW writes use. Read once, at construction, so a typo stops the boot. */
  readonly scheme: TwoFactorSealScheme;
  /** Receives one event per re-seal attempt. A throw from it is swallowed. */
  readonly onReseal?: (event: TwoFactorResealEvent) => void;
  /**
   * Receives every refusal to open a stored value, just before it is thrown. Better Auth surfaces the throw as a generic
   * server error, so this is where an operator learns WHICH key a row names (the message carries the key id and the variable
   * to put it in, never ciphertext or key material). A throw from it is swallowed.
   */
  readonly onRefusal?: (error: TwoFactorOpenError) => void;
}

function whereOf(data: { [k: string]: unknown }): WhereClause[] {
  return Array.isArray(data.where) ? (data.where as WhereClause[]) : [];
}

const isSecretModelField = (field: string): boolean => FIELDS.some(([model]) => model === field);

const hasSecretFields = (obj: Row): boolean =>
  FIELDS.some(([model]) => typeof obj[model] === "string");

/** What the legacy format is "bound" to: nothing. It is passed where a user id is required but never read. */
const NO_USER = "";

/** The user a row belongs to, or a refusal. Better Auth's model names the column `userId`. */
function userIdOf(row: Row | null): string {
  const userId = row?.userId;
  if (typeof userId !== "string" || userId.length === 0) {
    throw new Error("two-factor: no user id to bind the sealed value to (refused)");
  }
  return userId;
}

/** A `userId = <value>` condition, when the call has one. */
function directUserId(where: readonly WhereClause[]): string | undefined {
  const clause = where.find(
    (w) => w.field === "userId" && (w.operator === undefined || w.operator === "eq"),
  );
  return typeof clause?.value === "string" ? clause.value : undefined;
}

/** Better Auth's post-verification write: counters cleared, nothing else (see the header). */
function isVerificationReset(update: Row): boolean {
  const keys = Object.keys(update);
  return (
    keys.length === 2 &&
    update.failedVerificationCount === 0 &&
    "lockedUntil" in update &&
    update.lockedUntil === null
  );
}

/**
 * Decorate an adapter so the `twoFactor` secret + backup codes are encrypted at rest. `config.keySet` is called LAZILY
 * (memoized) on the first twoFactor operation — so creating the auth instance never requires the key (the config test /
 * password sign-in don't touch 2FA); fail-closed happens at 2FA-enrollment time.
 */
export function withTwoFactorEncryption<A extends EncryptableAdapter>(
  inner: A,
  config: TwoFactorEncryptionConfig,
): A {
  let cached: TwoFactorKeySet | undefined;
  const keys = (): TwoFactorKeySet => {
    cached ??= config.keySet();
    return cached;
  };
  const { scheme } = config;

  const sealFields = (obj: Row, userId: string): Row => {
    const out: Row = { ...obj };
    for (const [model, field] of FIELDS) {
      const value = out[model];
      if (typeof value === "string") {
        out[model] = sealTwoFactorValue(value, { keySet: keys(), scheme, userId, field });
      }
    }
    return out;
  };

  const refused = (error: TwoFactorOpenError): void => {
    try {
      config.onRefusal?.(error);
    } catch {
      // a reporting hook never changes what the refusal is
    }
  };

  /**
   * Open one stored cell. A ring value is bound to its user, so a missing user is a refusal; a legacy value binds none. Every
   * refusal to open is reported once, just before it is thrown.
   */
  const openCell = (value: string, userId: string | undefined, field: TwoFactorField): string => {
    try {
      const bound =
        classifyTwoFactorValue(value) === "ring" ? userIdOf({ userId }) : (userId ?? NO_USER);
      return openTwoFactorValue(value, { keySet: keys(), userId: bound, field }).plaintext;
    } catch (error) {
      if (error instanceof TwoFactorOpenError) refused(error);
      throw error;
    }
  };

  /** A copy of `row` with its sealed fields opened (a plain value passes through, as it always has). */
  const openFields = <T extends Row | null>(row: T, fallbackUserId?: string): T => {
    if (!row) return row;
    const out: Row = { ...row };
    for (const [model, field] of FIELDS) {
      const value = out[model];
      if (typeof value !== "string" || classifyTwoFactorValue(value) === "plain") continue;
      const userId = typeof row.userId === "string" ? row.userId : fallbackUserId;
      out[model] = openCell(value, userId, field);
    }
    return out as T;
  };

  /** The user a NEW value is sealed for: required under `ring`, unused by the legacy format. */
  const writeUserOf = (row: Row | null): string =>
    scheme === "ring" ? userIdOf(row) : typeof row?.userId === "string" ? row.userId : NO_USER;

  /**
   * The user for an update that names a row by something other than its user: read the row (only when the format binds one).
   * `null` means no such row, so the update would match nothing.
   */
  const userIdForWrite = async (where: readonly WhereClause[]): Promise<string | null> => {
    const direct = directUserId(where);
    if (direct) return direct;
    if (scheme !== "ring") return NO_USER;
    const row = await inner.findOne({ model: MODEL, where });
    return row ? userIdOf(row) : null;
  };

  /** The active key's id for a report, without ever letting a broken key configuration escape into a best-effort path. */
  const activeKeyId = (): string => {
    try {
      return keys().active.id;
    } catch {
      return "unavailable";
    }
  };

  const emit = (event: TwoFactorResealEvent): void => {
    try {
      config.onReseal?.(event);
    } catch {
      // a reporting hook never fails a sign-in
    }
  };

  /**
   * Move the row `where` names onto the active key, if it is not there. Best effort and idempotent: it never throws, writes only
   * through a compare-and-set on the ciphertexts it just read, and reports one event when it did (or tried) something.
   */
  const resealRow = async (where: readonly WhereClause[]): Promise<void> => {
    const run = inner.incrementOne;
    if (scheme !== "ring" || !run) return;
    let examined: TwoFactorField[] = [];
    try {
      const row = await inner.findOne({ model: MODEL, where });
      if (!row) return;
      const userId = userIdOf(row);
      const guard: WhereClause[] = [{ field: "id", value: row.id }];
      const set: Row = {};
      const moved: TwoFactorField[] = [];
      for (const [model, field] of FIELDS) {
        const cell = row[model];
        if (typeof cell !== "string" || classifyTwoFactorValue(cell) === "plain") continue;
        examined = [...examined, field];
        const result = resealTwoFactorValue(cell, { keySet: keys(), scheme, userId, field });
        if (!result.changed) continue;
        set[model] = result.stored;
        guard.push({ field: model, value: cell });
        moved.push(field);
      }
      if (moved.length === 0) return;
      const written = await run.call(inner, { model: MODEL, where: guard, increment: {}, set });
      emit({ outcome: written ? "resealed" : "conflict", fields: moved, toKeyId: activeKeyId() });
    } catch {
      emit({ outcome: "failed", fields: examined, toKeyId: activeKeyId() });
    }
  };

  return {
    ...inner,
    async create(data) {
      if (data.model !== MODEL) return inner.create(data);
      const userId = writeUserOf(data.data);
      const created = await inner.create({ ...data, data: sealFields(data.data, userId) });
      return openFields(created, userId);
    },
    async update(data) {
      if (data.model !== MODEL) return inner.update(data);
      const where = whereOf(data);
      if (hasSecretFields(data.update)) {
        const userId = await userIdForWrite(where);
        if (userId === null) return null;
        const updated = await inner.update({ ...data, update: sealFields(data.update, userId) });
        return openFields(updated, userId);
      }
      const updated = openFields(await inner.update(data));
      if (isVerificationReset(data.update)) await resealRow(where);
      return updated;
    },
    async updateMany(data) {
      if (data.model !== MODEL || !hasSecretFields(data.update)) return inner.updateMany(data);
      // Many rows cannot share one ring binding: under `ring` the call has to name its user (the legacy format binds none).
      const userId = directUserId(whereOf(data)) ?? (scheme === "ring" ? undefined : NO_USER);
      if (userId === undefined) {
        throw new Error("two-factor: updateMany of a sealed field must name its user (refused)");
      }
      return inner.updateMany({ ...data, update: sealFields(data.update, userId) });
    },
    async incrementOne(data) {
      const run = inner.incrementOne;
      if (!run) throw new Error("withTwoFactorEncryption: the inner adapter has no incrementOne");
      if (data.model !== MODEL) return run.call(inner, data);
      const where = whereOf(data);
      const secretWhere = where.filter((w) => isSecretModelField(w.field));
      const setsSecret = data.set !== undefined && hasSecretFields(data.set);
      if (secretWhere.length === 0 && !setsSecret) {
        return openFields(await run.call(inner, data));
      }
      const plainWhere = where.filter((w) => !isSecretModelField(w.field));
      const stored = await inner.findOne({ model: MODEL, where: plainWhere });
      if (!stored) return null;
      const rowUser = typeof stored.userId === "string" ? stored.userId : undefined;
      // Compare in plaintext, but swap against the stored ciphertext so the update stays atomic.
      const swapWhere: WhereClause[] = [...plainWhere];
      for (const clause of secretWhere) {
        const cell = stored[clause.field];
        const entry = FIELDS.find(([model]) => model === clause.field);
        if (typeof cell === "string" && entry && classifyTwoFactorValue(cell) !== "plain") {
          if (openCell(cell, rowUser, entry[1]) !== clause.value) return null;
          swapWhere.push({ ...clause, value: cell });
        } else {
          if (cell !== clause.value) return null;
          swapWhere.push(clause);
        }
      }
      const writeUser = writeUserOf(stored);
      const written = await run.call(inner, {
        ...data,
        where: swapWhere,
        ...(data.set ? { set: sealFields(data.set, writeUser) } : {}),
      });
      return openFields(written, rowUser);
    },
    async findOne(data) {
      const row = await inner.findOne(data);
      return data.model === MODEL ? openFields(row) : row;
    },
    async findMany(data) {
      const rows = await inner.findMany(data);
      return data.model === MODEL ? rows.map((row) => openFields(row)) : rows;
    },
  } as A;
}
