import type { SubmissionAttemptStore } from "@chartwarden/x12-837-client";
import {
  buildM23WorkerDeps,
} from "../modules/23-billing-medicare/jobs/m23-jobs";
import { buildSyntheticClaimMdTestTransport } from "../modules/23-billing-medicare/services/synthetic-claim-transport";

type Env = Readonly<Record<string, string | undefined>>;
type BaseWorkerDeps = Parameters<typeof buildM23WorkerDeps>[0];

/**
 * Application composition for the M23 workers. The isolated Claim.MD adapter is resolved here,
 * alongside the ordinary worker dependencies, and defaults to a network-denying fetch. The optional
 * intercepted fetch is a composition seam for private qualification tests; the application bootstrap
 * never supplies it.
 */
export function buildApplicationM23WorkerDeps(
  input: Omit<BaseWorkerDeps, "syntheticClaimMdTestTransport"> & {
    readonly env: Env;
    readonly attempts: SubmissionAttemptStore;
    readonly interceptedFetch?: typeof fetch;
  },
): ReturnType<typeof buildM23WorkerDeps> {
  const { env, attempts, interceptedFetch, ...baseDeps } = input;
  const syntheticClaimMdTestTransport = buildSyntheticClaimMdTestTransport(env, attempts, {
    ...(interceptedFetch ? { fetch: interceptedFetch } : {}),
  });
  return buildM23WorkerDeps({ ...baseDeps, syntheticClaimMdTestTransport });
}
