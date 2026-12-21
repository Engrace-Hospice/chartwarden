import type { SubmissionAttemptStore } from "@chartwarden/x12-837-client";
import type { createStediTestSubmissionResponseStore } from "../services/stedi-test-submission-response";
import {
  type IsolatedStediTestRuntimeBinding,
  buildSyntheticClaimMdTestTransport,
  buildSyntheticStediTestTransport,
} from "../services/synthetic-claim-transport";
import { buildM23WorkerDeps } from "./m23-jobs";

type Env = Readonly<Record<string, string | undefined>>;
type BaseWorkerDeps = Parameters<typeof buildM23WorkerDeps>[0];

/**
 * Application composition for the M23 workers. The isolated Claim.MD adapter is resolved here,
 * alongside the ordinary worker dependencies, and defaults to a network-denying fetch. The optional
 * intercepted fetch is a composition seam for private qualification tests; the application bootstrap
 * never supplies it.
 */
export function buildApplicationM23WorkerDeps(
  input: Omit<
    BaseWorkerDeps,
    | "syntheticClaimMdTestTransport"
    | "syntheticStediTestTransport"
    | "syntheticStediResponseStore"
    | "isolatedStediTestRuntimeBinding"
  > & {
    readonly env: Env;
    readonly attempts: SubmissionAttemptStore;
    readonly interceptedFetch?: typeof fetch;
    readonly syntheticStediResponseStore?: ReturnType<
      typeof createStediTestSubmissionResponseStore
    >;
    readonly isolatedStediTestRuntimeBinding?: IsolatedStediTestRuntimeBinding;
  },
): ReturnType<typeof buildM23WorkerDeps> {
  const {
    env,
    attempts,
    interceptedFetch,
    syntheticStediResponseStore,
    isolatedStediTestRuntimeBinding,
    ...baseDeps
  } = input;
  if (env.SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT === "1" && !syntheticStediResponseStore)
    throw new Error("protected Stedi Test response capture is required");
  const syntheticClaimMdTestTransport = buildSyntheticClaimMdTestTransport(env, attempts, {
    ...(interceptedFetch ? { fetch: interceptedFetch } : {}),
  });
  const syntheticStediTestTransport = buildSyntheticStediTestTransport(env, attempts, {
    ...(interceptedFetch ? { fetch: interceptedFetch } : {}),
    ...(isolatedStediTestRuntimeBinding
      ? { isolatedBinding: isolatedStediTestRuntimeBinding }
      : {}),
    ...(syntheticStediResponseStore
      ? { onTestClaimResponse: (response) => syntheticStediResponseStore.capture(response) }
      : {}),
  });
  return buildM23WorkerDeps({
    ...baseDeps,
    syntheticClaimMdTestTransport,
    syntheticStediTestTransport,
    syntheticStediResponseStore,
    isolatedStediTestRuntimeBinding,
  });
}
