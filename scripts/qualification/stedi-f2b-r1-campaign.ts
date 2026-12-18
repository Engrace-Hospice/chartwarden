import type { Stats } from "node:fs";
import { type FileHandle, chmod, lstat, mkdir, open } from "node:fs/promises";
import { STEDI_KNOWN_ACK_RECOVERY_STORAGE_HOST } from "@chartwarden/x12-837-client";

export const STEDI_F2B_R1_CAMPAIGN_ID = "STEDI-F2B-R1-RAW-277-RECOVERY-20261217-01";
export const STEDI_F2B_CONSUMED_JOURNAL_SHA256 =
  "eae32431af6707adcc8760c5f635a8413e1fc4b77cb8256ea2bc5d73e20d1427";
export const STEDI_F2B_CONSUMED_LOG_SHA256 =
  "6d53a739349a9b6679061a9a92642d5035f6ea420b989646dee9b581b7028f1c";
export const STEDI_F2B_CONSUMED_LOCK_SHA256 =
  "acc2513716e686410e4a79a24bde3bcb981cf108e7172e314834902ac0fdc203";

export function isExpectedConsumedF2bJournalDigest(value: string): boolean {
  return value === STEDI_F2B_CONSUMED_JOURNAL_SHA256;
}

export const STEDI_F2B_R1_SCOPE = Object.freeze({
  campaignId: STEDI_F2B_R1_CAMPAIGN_ID,
  account: "Engrace Stedi Test",
  mode: "test",
  credentialReference: "chartwarden-stedi-api-key",
  fileExecutionId: "1613f670-8414-4db3-aec9-e30c2984cba6",
  storageHostname: STEDI_KNOWN_ACK_RECOVERY_STORAGE_HOST,
  maxGetAttempts: 2,
  purpose: "known-277ca-raw-retrieval-only",
  accountIdentityProvenance: "operator-confirmed; no independently verified Stedi account UUID",
});

export const STEDI_F2B_R1_AUTH_ENV = Object.freeze({
  campaignId: "STEDI_F2B_R1_AUTH_CAMPAIGN_ID",
  account: "STEDI_F2B_R1_AUTH_ACCOUNT",
  mode: "STEDI_F2B_R1_AUTH_MODE",
  credentialReference: "STEDI_F2B_R1_AUTH_CREDENTIAL_REFERENCE",
  fileExecutionId: "STEDI_F2B_R1_AUTH_EXECUTION_ID",
  storageHostname: "STEDI_F2B_R1_AUTH_STORAGE_HOSTNAME",
  maxGetAttempts: "STEDI_F2B_R1_AUTH_MAX_GETS",
  purpose: "STEDI_F2B_R1_AUTH_PURPOSE",
});

export type StediF2bR1AuthorizationEnvironment = Record<string, string | undefined>;

export function hasExactStediF2bR1Authorization(
  environment: StediF2bR1AuthorizationEnvironment,
): boolean {
  const matchesScope = Object.entries(STEDI_F2B_R1_AUTH_ENV).every(([scopeKey, envKey]) => {
    const expected = STEDI_F2B_R1_SCOPE[scopeKey as keyof typeof STEDI_F2B_R1_SCOPE];
    return environment[envKey] === String(expected);
  });
  const isolated =
    environment.STEDI_API_KEY === undefined &&
    environment.STEDI_TEST_API_KEY === undefined &&
    environment.HTTP_PROXY === undefined &&
    environment.HTTPS_PROXY === undefined &&
    environment.ALL_PROXY === undefined &&
    environment.http_proxy === undefined &&
    environment.https_proxy === undefined &&
    environment.all_proxy === undefined;
  return matchesScope && isolated;
}

export interface OneUseCampaignPaths {
  readonly journalPath: string;
  readonly lockPath: string;
  readonly appendOnlyLogPath: string;
  readonly evidenceDirectory: string;
}

async function pathStat(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function oneUseCampaignStateExists(paths: OneUseCampaignPaths): Promise<boolean> {
  const entries = await Promise.all(
    [paths.journalPath, paths.lockPath, paths.appendOnlyLogPath, paths.evidenceDirectory].map(
      pathStat,
    ),
  );
  return entries.some((entry) => entry !== null);
}

/** Reserve the campaign once, before loading a credential or making any request. */
export async function reserveStediF2bR1Campaign(
  paths: OneUseCampaignPaths,
  initialJournal: Record<string, unknown>,
): Promise<FileHandle> {
  if (
    initialJournal.campaign !== STEDI_F2B_R1_CAMPAIGN_ID ||
    initialJournal.maxNewGetAttempts !== STEDI_F2B_R1_SCOPE.maxGetAttempts ||
    typeof initialJournal.startedAt !== "string"
  )
    throw new Error("F2B-R1 campaign scope is invalid");
  if (await oneUseCampaignStateExists(paths))
    throw new Error("F2B-R1 one-use authorization is already reserved");

  let lockHandle: FileHandle | undefined;
  let journalHandle: FileHandle | undefined;
  let appendOnlyLog: FileHandle | undefined;
  try {
    await mkdir(paths.evidenceDirectory, { mode: 0o700 });
    await chmod(paths.evidenceDirectory, 0o700);
    lockHandle = await open(paths.lockPath, "wx", 0o600);
    await lockHandle.writeFile(
      JSON.stringify({
        campaign: STEDI_F2B_R1_CAMPAIGN_ID,
        startedAt: initialJournal.startedAt,
        processId: process.pid,
      }),
    );
    await lockHandle.sync();
    await lockHandle.close();
    lockHandle = undefined;
    await chmod(paths.lockPath, 0o600);

    journalHandle = await open(paths.journalPath, "wx", 0o600);
    await journalHandle.writeFile(JSON.stringify(initialJournal, null, 2));
    await journalHandle.sync();
    await journalHandle.close();
    journalHandle = undefined;
    await chmod(paths.journalPath, 0o600);

    appendOnlyLog = await open(paths.appendOnlyLogPath, "wx", 0o600);
    await chmod(paths.appendOnlyLogPath, 0o600);
    return appendOnlyLog;
  } catch {
    await lockHandle?.close().catch(() => undefined);
    await journalHandle?.close().catch(() => undefined);
    await appendOnlyLog?.close().catch(() => undefined);
    // Partial state is intentionally retained so the authorization cannot be replayed.
    throw new Error("F2B-R1 one-use campaign reservation failed closed");
  }
}
