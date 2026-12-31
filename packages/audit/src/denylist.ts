// @chartwarden/audit — the audit field denylist (M1 spec §7.3, §8.5).
//
// An audit record proves WHAT a subject did to WHICH resource — it must not become a second
// copy of the PHI it describes (HIPAA §164.312(b)). Every before/after/context snapshot
// audit() writes is first run through redact(): any leaf key on the denylist is replaced with
// CENSOR. The leaf-key set mirrors the Pino `redact` paths in spec §8.5 so the audit log and
// the application logs strip exactly the same fields.

/** Leaf field names (compared case-insensitively) replaced with CENSOR in every snapshot. */
export const AUDIT_FIELD_DENYLIST: ReadonlySet<string> = new Set(
  [
    // credentials / secrets
    "password",
    "passwordHash",
    "token",
    "accessToken",
    "refreshToken",
    "apiKey",
    "secret",
    // The credential columns of the generic write-audit trigger's images. chartwarden_audit_trigger() records a row as
    // `to_jsonb(row)`, so the keys are the snake_case column names. Migrations 1597 and 1610 scrub these in new images; the
    // read path applies the same list to every image it returns. The match is exact, so each column is listed beside its
    // camelCase form (an app-built snapshot).
    "password_hash",
    "access_token_encrypted",
    "accessTokenEncrypted",
    "refresh_token_encrypted",
    "refreshTokenEncrypted",
    "id_token",
    "idToken",
    "secret_encrypted",
    "secretEncrypted",
    "backup_codes_encrypted",
    "backupCodesEncrypted",
    "token_hash",
    "tokenHash",
    "verification_token_hash",
    "verificationTokenHash",
    // The sealed identifier column of the provider-entity write-audit images (migration 1620 scrubs it in new images; the read
    // path applies this list to every image it returns).
    "tax_id_encrypted",
    "taxIdEncrypted",
    // direct identifiers
    "ssn",
    // GAP-010 — patient_identifier's envelope ciphertext and its SSN blind-index token (the SQL trigger's
    // scrub array is the primary control for that table; this is defence in depth for app-built snapshots).
    "valueEncrypted",
    "value_encrypted",
    "valueBlindIndex",
    "value_blind_index",
    "taxId",
    "mbi",
    "medicareNumber",
    "medicaidId",
    "dob",
    "dateOfBirth",
    // CW-AC-06 — the `patient` columns audit_phi_write_patient() scrubs (migration 1592; M5_AUDIT_DENYLIST, held equal to
    // the trigger by arch:audit-denylist-sync). Rows written BEFORE 1592 hold these raw, and the audit read API censors
    // through this set, so each snake_case column name is listed: the match is exact, so `dob` alone never covered `mrn`
    // or `race_codes`.
    "mrn",
    "legal_first_name",
    "legal_middle_name",
    "legal_last_name",
    "legal_name_suffix",
    "sex_assigned_at_birth",
    "gender_identity_code",
    "sexual_orientation_code",
    "pronouns_code",
    "marital_status_code",
    "race_codes",
    "ethnicity_codes",
    "deceased_date",
    "firstName",
    "lastName",
    "fullName",
    "address",
    "addressLine1",
    "phone",
    "email",
    // free text that may carry PHI
    "narrative",
    "note",
    "notes",
    "encounterText",
    // medication detail
    "medicationName",
    "dose",
  ].map((k) => k.toLowerCase()),
);

/** The marker written in place of a denylisted value. */
export const CENSOR = "[REDACTED]";

/** Marker used when a snapshot contains a reference cycle (keeps redact() total). */
export const CIRCULAR = "[CIRCULAR]";

/** True if `key` is on the denylist (case-insensitive). */
export function isDenied(key: string): boolean {
  return AUDIT_FIELD_DENYLIST.has(key.toLowerCase());
}

/**
 * Returns a deep copy of `value` with every denylisted leaf key replaced by CENSOR. Arrays
 * and nested objects are walked; reference cycles are collapsed to CIRCULAR; primitives and
 * other non-plain values pass through unchanged.
 */
export function redact<T>(value: T): T {
  return redactInner(value, new WeakSet<object>()) as T;
}

function redactInner(value: unknown, seen: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return CIRCULAR;
    seen.add(value);
    return value.map((v) => redactInner(v, seen));
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) return CIRCULAR;
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isDenied(k) ? CENSOR : redactInner(v, seen);
    }
    return out;
  }
  return value;
}

/** Redact an optional snapshot, preserving `undefined` so it stays absent in the row. */
export function redactSnapshot(
  snapshot: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return snapshot === undefined ? undefined : redact(snapshot);
}
