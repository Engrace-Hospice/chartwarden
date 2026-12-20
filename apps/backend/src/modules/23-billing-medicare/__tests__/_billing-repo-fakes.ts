// apps/backend/src/modules/23-billing-medicare/__tests__/_billing-repo-fakes.ts — in-memory doubles for
// the `@chartwarden/billing` `repositories` namespace, shared by the M23 SERVICE tests (assembly / validation /
// override). Each service constructs its repos internally as `new repositories.X(tx)`, so the tests swap the
// real Drizzle-backed classes for these stores via a `vi.mock("@chartwarden/billing")` PARTIAL override that
// keeps all pure domain (the HIPPS/SIA calculators, the rule registry, control-number, reducers, money)
// REAL and replaces only the data ports. NO DB, no Fastify, no BullMQ — plain Maps/arrays.
//
// This is NOT a test file (it ends in `.ts`, not `.test.ts`, so vitest's `*.test.ts` glob never collects it).
// It is intentionally typed loosely (`any` rows) — the goal is behavioral fidelity of the repo CONTRACT the
// services depend on (idempotent appends, version-checked transitions, point reads), not schema typing.

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The shared in-memory store every fake repo reads/writes. Reset between tests via {@link FakeStore.reset}. */
export interface FakeStore {
  readonly claims: Map<string, any>;
  readonly lines: any[];
  readonly perDiemClass: any[];
  readonly sia: any[];
  readonly runs: Map<string, any>;
  readonly results: Map<string, any>;
  readonly overrides: Map<string, any>;
  readonly history: any[];
  readonly emitted: any[];
  readonly submissions: Map<string, any>;
  readonly acknowledgments: Map<string, any>;
  readonly stagingBindings: any[];
  /** Resolved HETS eligibility checks (newest last) the RHC carry-over reads. */
  readonly eligibilityChecks: any[];
  reset(): void;
}

/** Build the fake `repositories` class bundle + its shared {@link FakeStore}. */
export function buildFakeRepositories(): {
  readonly store: FakeStore;
  readonly repos: Record<string, unknown>;
} {
  let seq = 0;
  const newId = (prefix: string): string => `${prefix}-${String(++seq).padStart(4, "0")}`;

  const store: FakeStore = {
    claims: new Map<string, any>(),
    lines: [],
    perDiemClass: [],
    sia: [],
    runs: new Map<string, any>(),
    results: new Map<string, any>(),
    overrides: new Map<string, any>(),
    history: [],
    emitted: [],
    submissions: new Map<string, any>(),
    acknowledgments: new Map<string, any>(),
    stagingBindings: [],
    eligibilityChecks: [],
    reset(): void {
      this.claims.clear();
      this.lines.length = 0;
      this.perDiemClass.length = 0;
      this.sia.length = 0;
      this.runs.clear();
      this.results.clear();
      this.overrides.clear();
      this.history.length = 0;
      this.emitted.length = 0;
      this.submissions.clear();
      this.acknowledgments.clear();
      this.stagingBindings.length = 0;
      this.eligibilityChecks.length = 0;
      seq = 0;
    },
  };

  class ClaimRepository {
    async create(input: any): Promise<any> {
      const row = {
        version: 0,
        state: "draft",
        createdAt: new Date(),
        updatedAt: new Date(),
        replacesClaimId: null,
        ...input,
      };
      store.claims.set(row.id, row);
      return row;
    }
    async findById(id: string): Promise<any> {
      return store.claims.get(id) ?? null;
    }
    async listByOrgPage(
      organizationId: string,
      filter: any,
      _cursor: unknown,
      _limit: unknown,
    ): Promise<{ items: any[]; nextCursor: string | null; hasMore: boolean }> {
      const items = [...store.claims.values()].filter(
        (c) =>
          c.organizationId === organizationId &&
          (!filter?.providerEntityId || c.providerEntityId === filter.providerEntityId) &&
          (!filter?.patientId || c.patientId === filter.patientId) &&
          (!filter?.state || c.state === filter.state),
      );
      return { items, nextCursor: null, hasMore: false };
    }
    async transitionToState(
      id: string,
      expectedVersion: number,
      nextState: string,
      patch: any,
    ): Promise<{ ok: boolean; row?: any; currentVersion: number | null }> {
      const c = store.claims.get(id);
      if (!c) return { ok: false, currentVersion: null };
      if (c.version !== expectedVersion) return { ok: false, currentVersion: c.version };
      const row = {
        ...c,
        ...(patch ?? {}),
        state: nextState,
        version: c.version + 1,
        updatedAt: new Date(),
      };
      store.claims.set(id, row);
      return { ok: true, row, currentVersion: row.version };
    }
    /** Mirrors the real repo: refresh the derived discharge codes without bumping `version`. */
    async refreshDischargeCodes(
      id: string,
      codes: { patientStatusCode: string | null; conditionCodes: string[]; occurrenceCodes: any[] },
    ): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      store.claims.set(id, { ...c, ...codes, updatedAt: new Date() });
      return true;
    }
    /** Mirrors the real repo: refresh the derived occurrence spans (late-NOE OSC 77) without bumping `version`. */
    async refreshOccurrenceSpans(id: string, spans: readonly any[]): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      store.claims.set(id, { ...c, occurrenceSpans: [...spans], updatedAt: new Date() });
      return true;
    }
    /** Mirrors the real repo: refresh the derived physician NPIs + name / diagnosis snapshot (migrations 1054 / 1068) without bumping `version`. */
    async refreshSnapshot(
      id: string,
      npis: { attendingPhysicianNpi: string | null; certifyingPhysicianNpi: string | null },
      snapshot: Record<string, unknown>,
    ): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      store.claims.set(id, { ...c, ...npis, ...snapshot, updatedAt: new Date() });
      return true;
    }
    /** Mirrors the real repo: refresh the expected payment (draft / validating / ready only) without bumping `version`. */
    async refreshExpectedPayment(id: string, expectedCents: number): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      if (!["draft", "validating", "ready"].includes(c.state)) {
        throw Object.assign(new Error("CLAIM_EXPECTED_PAYMENT_IMMUTABLE"), {
          code: "CLAIM_EXPECTED_PAYMENT_IMMUTABLE",
          statusCode: 409,
        });
      }
      if (c.totalExpectedPaymentCents === expectedCents) return false;
      store.claims.set(id, {
        ...c,
        totalExpectedPaymentCents: expectedCents,
        updatedAt: new Date(),
      });
      return true;
    }
    /** Mirrors the real repo: refresh the wage-index value codes (migration 1059) without bumping `version`. */
    async refreshValueCodes(
      id: string,
      valueCodes: readonly { code: string; cbsaCode: string }[],
    ): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      store.claims.set(id, { ...c, valueCodes, updatedAt: new Date() });
      return true;
    }
    /** Mirrors the real repo: refresh the admission type + point of origin (migration 1057) without bumping `version`. */
    async refreshAdmissionCodes(
      id: string,
      codes: { admissionTypeCode: string | null; admissionSourceCode: string | null },
    ): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c) return false;
      store.claims.set(id, { ...c, ...codes, updatedAt: new Date() });
      return true;
    }
    /** Mirrors the real repo: re-type a claim guarded on its stored TOB, without bumping `version`. */
    async refreshTypeOfBill(id: string, fromTob: string, toTob: string): Promise<boolean> {
      const c = store.claims.get(id);
      if (!c || c.tob !== fromTob) return false;
      store.claims.set(id, { ...c, tob: toTob, updatedAt: new Date() });
      return true;
    }
  }

  class ClaimLineRepository {
    async insertBatch(rows: readonly any[]): Promise<any[]> {
      return rows.map((r) => {
        const row = { id: newId("line"), ...r };
        store.lines.push(row);
        return row;
      });
    }
    async listForClaim(claimId: string): Promise<any[]> {
      return store.lines.filter((line) => line.claimId === claimId);
    }
  }

  class PerDiemRateCalculationRepository {
    async append(v: any): Promise<any> {
      const row = { id: newId("perDiemClass"), ...v, calculatedAt: v.calculatedAt ?? new Date() };
      store.perDiemClass.push(row);
      return row;
    }
    async findByClaim(claimId: string): Promise<any> {
      return [...store.perDiemClass].reverse().find((row) => row.claimId === claimId) ?? null;
    }
  }

  class SiaCalculationRepository {
    /** Mirrors the real repo: the next `units_v2` revision of the claim (latest + 1, or 1). */
    async appendSiaRevision(input: any): Promise<any> {
      const latest = Math.max(
        0,
        ...store.sia.filter((r) => r.claimId === input.claimId).map((r) => r.revision),
      );
      const row = {
        id: newId("sia"),
        ...input,
        basis: "units_v2",
        revision: latest + 1,
        calculatedAt: new Date(),
      };
      store.sia.push(row);
      return row;
    }
    /** Mirrors the real repo: the claim's highest revision, or null. */
    async findLatestSiaByClaim(claimId: string): Promise<any> {
      const rows = store.sia.filter((row) => row.claimId === claimId);
      return rows.reduce(
        (best, row) => (best === null || row.revision > best.revision ? row : best),
        null,
      );
    }
  }

  class ClaimStateHistoryRepository {
    async append(v: any): Promise<any> {
      const row = { id: newId("hist"), ...v };
      store.history.push(row);
      return row;
    }
  }

  class ValidationRunRepository {
    async append(v: any): Promise<any> {
      // Idempotent on (claimId, trigger, runInputHash) — mirrors the real onConflictDoNothing append.
      const existing = [...store.runs.values()].find(
        (r) =>
          r.claimId === v.claimId && r.trigger === v.trigger && r.runInputHash === v.runInputHash,
      );
      if (existing) return existing;
      const row = { id: v.id ?? newId("run"), ...v };
      store.runs.set(row.id, row);
      return row;
    }
    async findById(id: string): Promise<any> {
      return store.runs.get(id) ?? null;
    }
    async findByIdempotency(claimId: string, trigger: string, runInputHash: string): Promise<any> {
      return (
        [...store.runs.values()].find(
          (r) => r.claimId === claimId && r.trigger === trigger && r.runInputHash === runInputHash,
        ) ?? null
      );
    }
    async findLatestForClaim(claimId: string): Promise<any> {
      const rs = [...store.runs.values()].filter((r) => r.claimId === claimId);
      return rs.length > 0 ? rs[rs.length - 1] : null;
    }
    async findLatestForClaims(claimIds: readonly string[]): Promise<any[]> {
      return claimIds.flatMap((id) => {
        const rs = [...store.runs.values()].filter((r) => r.claimId === id);
        return rs.length > 0 ? [rs[rs.length - 1]] : [];
      });
    }
    async listForClaim(claimId: string): Promise<any[]> {
      return [...store.runs.values()].filter((r) => r.claimId === claimId);
    }
  }

  class ValidationResultRepository {
    async appendBatch(values: readonly any[]): Promise<any[]> {
      return values.map((v) => {
        const row = { id: newId("res"), recordedAt: new Date(), ...v };
        store.results.set(row.id, row);
        return row;
      });
    }
    async append(v: any): Promise<any> {
      const row = { id: newId("res"), recordedAt: new Date(), ...v };
      store.results.set(row.id, row);
      return row;
    }
    async findById(id: string): Promise<any> {
      return store.results.get(id) ?? null;
    }
    async listFailuresForRun(validationRunId: string): Promise<any[]> {
      return [...store.results.values()].filter(
        (r) => r.validationRunId === validationRunId && r.outcome === "fail",
      );
    }
    async listForRun(validationRunId: string): Promise<any[]> {
      return [...store.results.values()].filter((r) => r.validationRunId === validationRunId);
    }
  }

  class ValidationOverrideRepository {
    async append(v: any): Promise<any> {
      // Idempotent on resultId — mirrors the real onConflictDoNothing(target=result_id) append.
      const existing = [...store.overrides.values()].find((o) => o.resultId === v.resultId);
      if (existing) return existing;
      const row = { id: newId("ovr"), appliedAt: new Date(), ...v };
      store.overrides.set(row.id, row);
      return row;
    }
    async findById(id: string): Promise<any> {
      return store.overrides.get(id) ?? null;
    }
    async findByResult(resultId: string): Promise<any> {
      return [...store.overrides.values()].find((o) => o.resultId === resultId) ?? null;
    }
    async listByResultIds(resultIds: readonly string[]): Promise<any[]> {
      return [...store.overrides.values()].filter((o) => resultIds.includes(o.resultId));
    }
  }

  class EligibilityCheckRepository {
    async findLatestResolvedForPatient(orgId: string, patientId: string): Promise<any> {
      return (
        [...store.eligibilityChecks]
          .reverse()
          .find((c) => c.organizationId === orgId && c.patientId === patientId) ?? null
      );
    }
  }

  class ClaimSubmissionRepository {
    async append(v: any): Promise<any> {
      const existing = [...store.submissions.values()].find(
        (row) => row.claimId === v.claimId && row.attemptIndex === v.attemptIndex,
      );
      if (existing) return existing;
      const row = {
        id: v.id ?? newId("submission"),
        outcomeReason: null,
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: null,
        dispatchState: "pending",
        dispatchReasonCode: null,
        createdAt: new Date(),
        ...v,
      };
      store.submissions.set(row.id, row);
      return row;
    }
    async findById(id: string): Promise<any> {
      return store.submissions.get(id) ?? null;
    }
    async findLatestForClaim(claimId: string): Promise<any> {
      return (
        [...store.submissions.values()]
          .filter((row) => row.claimId === claimId)
          .sort((a, b) => b.attemptIndex - a.attemptIndex)[0] ?? null
      );
    }
    async listForClaim(claimId: string): Promise<any[]> {
      return [...store.submissions.values()]
        .filter((row) => row.claimId === claimId)
        .sort((a, b) => a.attemptIndex - b.attemptIndex);
    }
    async findLatestAttempt(providerEntityId: string, controlNumber: string): Promise<any> {
      return (
        [...store.submissions.values()]
          .filter(
            (row) =>
              row.providerEntityId === providerEntityId &&
              (row.externalPatientControlNumber === controlNumber ||
                (row.externalPatientControlNumber == null &&
                  row.claimControlNumber === controlNumber)),
          )
          .sort((a, b) => b.attemptIndex - a.attemptIndex)[0] ?? null
      );
    }
    async terminalize(id: string, patch: any): Promise<any> {
      const current = store.submissions.get(id);
      if (!current) return null;
      const row = { ...current, ...patch, dispatchState: "finished" };
      store.submissions.set(id, row);
      return row;
    }
    async beginDispatch(id: string): Promise<any> {
      const current = store.submissions.get(id);
      if (!current) throw new Error(`submission ${id} not found`);
      if (current.outcome !== "queued" || current.dispatchState === "finished") {
        return { kind: "terminal", row: current };
      }
      if (current.dispatchState === "sending" || current.dispatchState === "in_doubt") {
        return { kind: "already_started", row: current };
      }
      const token = newId("dispatch");
      const row = { ...current, dispatchState: "sending", dispatchToken: token };
      store.submissions.set(id, row);
      return { kind: "claimed", row, token };
    }
    async markDispatchInDoubt(id: string, token: string, reasonCode: string): Promise<any> {
      const current = store.submissions.get(id);
      if (!current || current.dispatchToken !== token || current.dispatchState !== "sending") {
        throw new Error(`submission ${id} dispatch fencing token mismatch`);
      }
      const row = { ...current, dispatchState: "in_doubt", dispatchReasonCode: reasonCode };
      store.submissions.set(id, row);
      return row;
    }
    async finishDispatch(id: string, token: string, _state: string, patch: any): Promise<any> {
      const current = store.submissions.get(id);
      if (
        !current ||
        current.dispatchToken !== token ||
        !["sending", "in_doubt"].includes(current.dispatchState)
      ) {
        return null;
      }
      const row = { ...current, ...patch, dispatchState: "finished" };
      store.submissions.set(id, row);
      return row;
    }
  }

  class ClaimAcknowledgmentRepository {
    async append(v: any): Promise<any> {
      const existing = [...store.acknowledgments.values()].find(
        (row) => row.macJurisdiction === v.macJurisdiction && row.ackFileUri === v.ackFileUri,
      );
      if (existing) return existing;
      const now = new Date();
      const row = {
        id: v.id ?? newId("ack"),
        ...v,
        ackReceivedAt: v.ackReceivedAt ?? now,
        parsedAt: v.parsedAt ?? now,
        createdAt: v.createdAt ?? now,
      };
      store.acknowledgments.set(row.id, row);
      return row;
    }
    async listForClaim(claimId: string): Promise<any[]> {
      return [...store.acknowledgments.values()].filter((row) => row.claimId === claimId);
    }
  }

  const repos: Record<string, unknown> = {
    ClaimRepository,
    EligibilityCheckRepository,
    ClaimLineRepository,
    PerDiemRateCalculationRepository,
    SiaCalculationRepository,
    ClaimStateHistoryRepository,
    ValidationRunRepository,
    ValidationResultRepository,
    ValidationOverrideRepository,
    ClaimSubmissionRepository,
    ClaimAcknowledgmentRepository,
  };

  return { store, repos };
}

/**
 * A fake `db` whose `withOrgContext` path resolves to a no-op transaction handle. `withOrgContext` calls
 * `db.transaction(cb)` then `cb(tx)` after `tx.execute(set_config…)`; the fake repos ignore `tx` entirely.
 */
export function makeFakeDb(storeForTx?: FakeStore): unknown {
  const tx = {
    execute: async (): Promise<unknown> => undefined,
    insert: () => ({
      values: (value: unknown) => {
        storeForTx?.stagingBindings.push(value);
        return Promise.resolve(undefined);
      },
    }),
  };
  return { transaction: async (cb: (t: unknown) => Promise<unknown>) => cb(tx) };
}
