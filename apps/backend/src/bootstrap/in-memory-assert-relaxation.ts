// apps/backend/src/bootstrap/in-memory-assert-relaxation.ts — a production boot that continues past standing in-memory
// bindings (`CHARTWARDEN_INMEM_ASSERT=warn`, see in-memory-ledger.ts) says so loudly and leaves one critical audit row,
// `platform.in_memory_assertion_relaxed`, carrying the operator's written reason and how many bindings were tolerated.
// Production refuses to serve a relaxation it could not record, like the MFA relaxation
// (modules/02-identity/mfa-relaxation.ts). The reason itself is REQUIRED in production by `collectEnvProblems`
// (bootstrap/env.ts) before this runs.
import { randomUUID } from "node:crypto";
import type { auditPlatformEvent } from "@chartwarden/audit";
import { inMemoryAssertReason, resolveInMemoryAssertMode } from "./in-memory-ledger";

type PlatformAuditEvent = Parameters<typeof auditPlatformEvent>[1];

export const INMEM_ASSERT_RELAXED_EVENT = "platform.in_memory_assertion_relaxed";

export interface InMemoryAssertRelaxationDeps {
  /** What `assertNoInMemoryBindingsOnDbBoot` returned: how many bindings the boot was let continue past. */
  readonly tolerated: number;
  readonly env: {
    readonly NODE_ENV?: string | undefined;
    readonly CHARTWARDEN_INMEM_ASSERT?: string | undefined;
    readonly CHARTWARDEN_INMEM_ASSERT_REASON?: string | undefined;
  };
  readonly processRole: string;
  /** The platform-scoped audit writer (`auditPlatformEvent` over the app DB handle in production). */
  readonly audit: (event: PlatformAuditEvent) => Promise<unknown>;
  readonly log: {
    warn(context: Record<string, unknown>, message: string): void;
    error(context: Record<string, unknown>, message: string): void;
  };
}

export async function recordInMemoryAssertRelaxation(
  deps: InMemoryAssertRelaxationDeps,
): Promise<void> {
  if (deps.tolerated === 0) return;
  if (deps.env.NODE_ENV !== "production") return;
  if (resolveInMemoryAssertMode(deps.env) !== "warn") return;
  const reason = inMemoryAssertReason(deps.env);
  deps.log.warn(
    { reason, bindings: deps.tolerated },
    "the in-memory binding assertion is RELAXED (CHARTWARDEN_INMEM_ASSERT=warn): this production boot continues with in-memory bindings standing",
  );
  try {
    await deps.audit({
      eventType: INMEM_ASSERT_RELAXED_EVENT,
      resourceKind: "boot_assertion",
      outcome: "success",
      severity: "critical",
      correlationId: randomUUID(),
      retentionClass: "compliance",
      context: {
        reason,
        bindings: deps.tolerated,
        processRole: deps.processRole,
        nodeEnv: deps.env.NODE_ENV,
      },
    });
  } catch (err) {
    deps.log.error(
      { err },
      "recording the in-memory assertion relaxation in the audit trail failed",
    );
    throw new Error(
      `refusing to boot with the in-memory assertion relaxed and the relaxation unaudited (${INMEM_ASSERT_RELAXED_EVENT})`,
    );
  }
}
