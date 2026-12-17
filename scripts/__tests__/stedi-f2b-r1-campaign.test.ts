import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type OneUseCampaignPaths,
  STEDI_F2B_CONSUMED_JOURNAL_SHA256,
  STEDI_F2B_R1_AUTH_ENV,
  STEDI_F2B_R1_CAMPAIGN_ID,
  STEDI_F2B_R1_SCOPE,
  hasExactStediF2bR1Authorization,
  isExpectedConsumedF2bJournalDigest,
  oneUseCampaignStateExists,
  reserveStediF2bR1Campaign,
} from "../qualification/stedi-f2b-r1-campaign";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "chartwarden-stedi-f2b-r1-"));
  temporaryDirectories.push(directory);
  return directory;
}

function campaignPaths(directory: string, name: string): OneUseCampaignPaths {
  return {
    journalPath: join(directory, `.${name}.json`),
    lockPath: join(directory, `.${name}.lock`),
    appendOnlyLogPath: join(directory, `.${name}.ndjson`),
    evidenceDirectory: join(directory, name),
  };
}

function initialJournal(predecessorJournalSha256 = "a".repeat(64)) {
  return {
    schemaVersion: 1,
    campaign: STEDI_F2B_R1_CAMPAIGN_ID,
    predecessorCampaign: "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL",
    predecessorJournalSha256,
    operatorAuthorization: STEDI_F2B_R1_SCOPE,
    maxNewGetAttempts: STEDI_F2B_R1_SCOPE.maxGetAttempts,
    startedAt: "2026-12-17T16:00:00.000Z",
    state: "IN_PROGRESS",
    requests: [],
  };
}

function authorizedEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(STEDI_F2B_R1_AUTH_ENV).map(([scopeKey, envName]) => [
      envName,
      String(STEDI_F2B_R1_SCOPE[scopeKey as keyof typeof STEDI_F2B_R1_SCOPE]),
    ]),
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("separately authorized F2B-R1 campaign", () => {
  it("recognizes only the preserved consumed F2B journal digest", () => {
    expect(isExpectedConsumedF2bJournalDigest(STEDI_F2B_CONSUMED_JOURNAL_SHA256)).toBe(true);
    expect(isExpectedConsumedF2bJournalDigest("0".repeat(64))).toBe(false);
  });

  it("requires the exact campaign, account, Test key reference, execution, host, purpose, and budget", () => {
    const environment = authorizedEnvironment();
    expect(hasExactStediF2bR1Authorization(environment)).toBe(true);
    for (const key of Object.values(STEDI_F2B_R1_AUTH_ENV)) {
      const mismatched = { ...environment, [key]: "wrong-scope" };
      expect(hasExactStediF2bR1Authorization(mismatched)).toBe(false);
    }
    expect(
      hasExactStediF2bR1Authorization({ ...environment, STEDI_API_KEY: "not-a-real-value" }),
    ).toBe(false);
    expect(
      hasExactStediF2bR1Authorization({ ...environment, HTTPS_PROXY: "http://proxy.invalid" }),
    ).toBe(false);
  });

  it("keeps the consumed F2B journal unusable and unchanged while a distinct R1 campaign starts", async () => {
    const directory = await makeTemporaryDirectory();
    const historicalPaths = campaignPaths(directory, "stedi-f2b-known-277");
    const historicalBytes = new TextEncoder().encode(
      JSON.stringify({ campaign: "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL", state: "IN_PROGRESS" }),
    );
    await mkdir(historicalPaths.evidenceDirectory, { mode: 0o700 });
    await writeFile(historicalPaths.journalPath, historicalBytes, { mode: 0o600 });
    await writeFile(historicalPaths.lockPath, "consumed", { mode: 0o600 });
    await writeFile(historicalPaths.appendOnlyLogPath, "reserved", { mode: 0o600 });
    const historicalDigest = createHash("sha256").update(historicalBytes).digest("hex");

    expect(await oneUseCampaignStateExists(historicalPaths)).toBe(true);
    await expect(reserveStediF2bR1Campaign(historicalPaths, initialJournal())).rejects.toThrow(
      "one-use authorization is already reserved",
    );
    expect(Buffer.from(await readFile(historicalPaths.journalPath)).equals(historicalBytes)).toBe(
      true,
    );
    expect(
      createHash("sha256")
        .update(await readFile(historicalPaths.journalPath))
        .digest("hex"),
    ).toBe(historicalDigest);

    const recoveryPaths = campaignPaths(directory, "stedi-f2b-r1-raw-277-recovery");
    const log = await reserveStediF2bR1Campaign(recoveryPaths, initialJournal(historicalDigest));
    await log.close();
    const recoveryJournal = JSON.parse(await readFile(recoveryPaths.journalPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(recoveryJournal.campaign).toBe(STEDI_F2B_R1_CAMPAIGN_ID);
    expect(recoveryJournal.predecessorJournalSha256).toBe(historicalDigest);
    expect(Buffer.from(await readFile(historicalPaths.journalPath)).equals(historicalBytes)).toBe(
      true,
    );
  });

  it("refuses replay after the new authorization has created its one-use state", async () => {
    const directory = await makeTemporaryDirectory();
    const paths = campaignPaths(directory, "stedi-f2b-r1-raw-277-recovery");
    const log = await reserveStediF2bR1Campaign(paths, initialJournal());
    await log.close();
    const journalBefore = await readFile(paths.journalPath);

    await expect(reserveStediF2bR1Campaign(paths, initialJournal())).rejects.toThrow(
      "one-use authorization is already reserved",
    );
    expect(Buffer.from(await readFile(paths.journalPath)).equals(journalBefore)).toBe(true);
  });

  it("allows only one concurrent invocation to reserve the same authorization", async () => {
    const directory = await makeTemporaryDirectory();
    const paths = campaignPaths(directory, "stedi-f2b-r1-raw-277-recovery");
    const results = await Promise.allSettled([
      reserveStediF2bR1Campaign(paths, initialJournal()),
      reserveStediF2bR1Campaign(paths, initialJournal()),
    ]);
    const fulfilled = results.filter(
      (
        result,
      ): result is PromiseFulfilledResult<Awaited<ReturnType<typeof reserveStediF2bR1Campaign>>> =>
        result.status === "fulfilled",
    );
    expect(fulfilled).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    await fulfilled[0]!.value.close();
  });
});
