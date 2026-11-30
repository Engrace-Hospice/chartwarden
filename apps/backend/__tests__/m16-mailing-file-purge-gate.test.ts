// CW-BR-10 follow-up (#1226) — the ARCHITECTURE §24.2 certificate gate of the mailing-file purge, WITHOUT a database: an executing pass files a request and
// destroys nothing on its own; it destroys only the files an APPROVED, FRESH request names; a pending request is not an error; a held (rejected) or expired one
// is never acted on; an approval that is lost stops the destroy; an oversize new request is refused whole. The destroy, the holds and the tenancy are proven
// against real Postgres, with the real M4 workflow, in m16-mailing-file-purge.live.test.ts.
import { schema } from "@chartwarden/db";
import type { DocumentId, OrgDocumentAccessProvider } from "@chartwarden/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { purgeMailingFilesForOrg } from "../src/modules/16-bereavement/jobs/mailing-file-purge";
import {
  type MailingFileCertificatePort,
  classifyRequest,
  documentsInFlight,
  requestNotBefore,
} from "../src/modules/16-bereavement/jobs/mailing-file-purge-requests";

const ORG = "a1630000-0000-4000-8000-0000000000a1";
const D1 = "d1630000-0000-4000-8000-0000000000d1";
const D2 = "d1630000-0000-4000-8000-0000000000d2";
const D3 = "d1630000-0000-4000-8000-0000000000d3";
const GONE = "d1630000-0000-4000-8000-0000000000ee";
const NEW_CERT = "c0de0000-0000-4000-8000-000000000099";
const CERT_A = "c0de0000-0000-4000-8000-0000000000a1";
const NOW = new Date("2027-06-30T12:00:00.000Z");
const FILE_CREATED = "2027-05-01T00:00:00.000Z"; // unreferenced and older than its 7-day grace: due under the rule
const FRESH = new Date("2027-06-20T00:00:00.000Z");
const STALE = new Date("2027-04-01T00:00:00.000Z"); // older than the 35-day validity

const noHolds = {
  activeScopeForOrg: async () => ({ orgWide: false, patientIds: new Set<string>() }),
};
const orgWideHold = {
  activeScopeForOrg: async () => ({ orgWide: true, patientIds: new Set<string>() }),
};

type RequestRow = { certificateId: string; documentIds: string[] };

/**
 * A fake tenant database: the request report rows it holds (or a function giving them per load, to model another pass filing a request between two loads),
 * and every insert it was given. Nothing else is read (unreferenced files have no run).
 */
function fakeDb(requestRowsOrLoader: readonly RequestRow[] | (() => readonly RequestRow[])) {
  const requestRows = () =>
    typeof requestRowsOrLoader === "function" ? requestRowsOrLoader() : requestRowsOrLoader;
  const inserted: Record<string, unknown>[] = [];
  const query = (result: readonly unknown[]) => {
    const q = Promise.resolve(result) as Promise<readonly unknown[]> & {
      orderBy: () => unknown;
      limit: () => unknown;
    };
    q.orderBy = () => q;
    q.limit = () => q;
    return q;
  };
  const tx = {
    execute: async () => [],
    select: () => ({
      from: (table: unknown) => ({
        where: () =>
          query(table === schema.bereavementMailingFilePurgeRequest ? requestRows() : []),
      }),
    }),
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        inserted.push(v);
      },
    }),
  };
  return {
    db: { transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) },
    inserted,
  };
}

type CertState = { status: string; createdAt: Date };
type CloseCall = { status: string; destroyed: number; refused: number; certificateId: string };

/** M4's certificate seam as a double: the states it reports, and every open / close it was asked for. */
function certificateSeam(
  states: Record<string, CertState>,
  opts: { live?: boolean; closes?: boolean } = {},
) {
  const opened: { recordCount: number; rangeStart: Date; rangeEnd: Date }[] = [];
  const closed: CloseCall[] = [];
  const port: MailingFileCertificatePort = {
    open: async (_tx, input) => {
      opened.push({
        recordCount: input.recordCount,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
      });
      return { id: NEW_CERT };
    },
    states: async (_tx, _org, ids) =>
      new Map(ids.flatMap((id) => (states[id] ? [[id, states[id] as CertState] as const] : []))),
    isLive: async () => opts.live ?? true,
    close: async (_tx, _ctx, input) => {
      closed.push({
        status: input.status,
        destroyed: input.destroyed,
        refused: input.refused,
        certificateId: input.certificateId,
      });
      return opts.closes ?? true;
    },
  };
  return { port, opened, closed };
}

/** An M22 seam double listing `ids` (all due) and recording every destroy. */
function documentSeam(ids: readonly string[]) {
  const destroyed: string[] = [];
  const provider = {
    listOrgDocumentsForPurge: async () => ({
      documents: ids.map((documentId) => ({
        documentId: documentId as DocumentId,
        createdAt: FILE_CREATED as never,
        held: false,
      })),
      truncated: false as const,
    }),
    destroyOrgDocument: async (args: { documentId: DocumentId }) => {
      destroyed.push(args.documentId);
      return { destroyed: true as const, objectVersionsDestroyed: 1 };
    },
  } as unknown as OrgDocumentAccessProvider;
  return { provider: () => provider, destroyed };
}

function deps(over: {
  db: unknown;
  docs: ReturnType<typeof documentSeam>;
  certs: ReturnType<typeof certificateSeam>;
  holds?: typeof noHolds;
  cap?: number;
}) {
  return {
    db: over.db,
    legalHolds: over.holds ?? noHolds,
    orgDocuments: over.docs.provider,
    certificates: over.certs.port,
    mailingFilePurge: {
      execute: true,
      executionSupported: true,
      ...(over.cap ? { maxFilesPerOrgRun: over.cap } : {}),
    },
    now: () => NOW,
  } as never;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("CW-BR-10 #1226 — the request phase from its certificate (pure)", () => {
  const notBefore = requestNotBefore(NOW);
  it("a fresh pending / approved / held certificate keeps its phase", () => {
    expect(classifyRequest({ status: "pending", createdAt: FRESH }, notBefore)).toBe("pending");
    expect(classifyRequest({ status: "approved", createdAt: FRESH }, notBefore)).toBe("approved");
    expect(classifyRequest({ status: "held", createdAt: FRESH }, notBefore)).toBe("held");
  });
  it("executed and partial_refused are closed, whatever their age", () => {
    expect(classifyRequest({ status: "executed", createdAt: STALE }, notBefore)).toBe("closed");
    expect(classifyRequest({ status: "partial_refused", createdAt: FRESH }, notBefore)).toBe(
      "closed",
    );
  });
  it("an approval older than the 35-day validity, or a certificate that is not there, is expired: never acted on", () => {
    expect(classifyRequest({ status: "approved", createdAt: STALE }, notBefore)).toBe("expired");
    expect(classifyRequest({ status: "pending", createdAt: STALE }, notBefore)).toBe("expired");
    expect(classifyRequest(undefined, notBefore)).toBe("expired");
  });
  it("only a pending, approved or held request keeps its files from being requested again", () => {
    const requests = [
      { certificateId: "1", documentIds: [D1], phase: "pending" as const, certificateStatus: null },
      { certificateId: "2", documentIds: [D2], phase: "held" as const, certificateStatus: null },
      { certificateId: "3", documentIds: [D3], phase: "closed" as const, certificateStatus: null },
      {
        certificateId: "4",
        documentIds: [GONE],
        phase: "expired" as const,
        certificateStatus: null,
      },
    ];
    expect([...documentsInFlight(requests)].sort()).toEqual([D1, D2].sort());
  });
});

describe("CW-BR-10 #1226 — an executing pass", () => {
  it("with no request yet, FILES one (count, range, named ids, basis, rule) and destroys NOTHING", async () => {
    const { db, inserted } = fakeDb([]);
    const docs = documentSeam([D1, D2]);
    const certs = certificateSeam({});
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([]);
    expect(out).toMatchObject({ mode: "execute", due: 2, destroyed: 0, requested: 2 });
    expect(certs.opened).toEqual([
      { recordCount: 2, rangeStart: new Date(FILE_CREATED), rangeEnd: new Date(FILE_CREATED) },
    ]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      organizationId: ORG,
      certificateId: NEW_CERT,
      documentIds: [D1, D2],
      plannedCount: 2,
      basisCounts: { unreferenced: 2 },
      retentionRule: { mailedDays: 396, cancelledGraceDays: 30, unreferencedGraceDays: 7 },
    });
    expect(certs.closed).toEqual([]);
  });

  it("a PENDING request is not an error: nothing destroyed, nothing filed again, the files counted as awaiting approval", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "pending", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(out).toMatchObject({ destroyed: 0, requested: 0, awaitingApproval: 1, failed: 0 });
    expect(docs.destroyed).toEqual([]);
    expect(certs.opened).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it("an APPROVED, fresh request destroys exactly the files it names and closes its certificate as executed", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([D1]);
    expect(out).toMatchObject({ destroyed: 1, certificatesClosed: 1, requested: 0, failed: 0 });
    expect(certs.closed).toEqual([
      { certificateId: CERT_A, status: "executed", destroyed: 1, refused: 0 },
    ]);
    expect(inserted).toEqual([]); // the destroyed file is not asked for again
  });

  it("destroys ONLY the named files: a due file the request does not name waits for its own request", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1, D2]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([D1]);
    expect(out).toMatchObject({ destroyed: 1, requested: 1 });
    expect(certs.opened).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ documentIds: [D2], plannedCount: 1 });
  });

  it("a named file that is already gone (an earlier tick destroyed it) counts as destroyed, and the certificate closes as executed", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [GONE, D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: FRESH } });
    await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([D1]);
    expect(certs.closed).toEqual([
      { certificateId: CERT_A, status: "executed", destroyed: 2, refused: 0 },
    ]);
  });

  it("a hold that lands after the approval WINS: the named file stays and the certificate closes as partial_refused", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs, holds: orgWideHold }), ORG);
    expect(docs.destroyed).toEqual([]);
    expect(out).toMatchObject({ destroyed: 0, refused: 1, held: 1 });
    expect(certs.closed).toEqual([
      { certificateId: CERT_A, status: "partial_refused", destroyed: 0, refused: 1 },
    ]);
  });

  it("an approval the officer takes back (the certificate is no longer approved) stops the destroy and closes nothing", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam(
      { [CERT_A]: { status: "approved", createdAt: FRESH } },
      { live: false, closes: false },
    );
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([]);
    expect(out).toMatchObject({ destroyed: 0, refused: 1, certificatesClosed: 0 });
  });

  it("a HELD (rejected) request is recorded, never acted on, and its files are not asked for again", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "held", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(out).toMatchObject({ destroyed: 0, requested: 0, awaitingApproval: 1 });
    expect(docs.destroyed).toEqual([]);
    expect(certs.opened).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it("an EXPIRED approval is never acted on: the files are requested again", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: STALE } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([]);
    expect(out).toMatchObject({ destroyed: 0, requested: 1, certificatesClosed: 0 });
    expect(inserted[0]).toMatchObject({ documentIds: [D1] });
  });

  it("an EXPIRED approval that already destroyed some files is still certified for them: closed once, partial_refused for the file still listed, and that file is requested again", async () => {
    const { db, inserted } = fakeDb([{ certificateId: CERT_A, documentIds: [GONE, D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: STALE } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([]); // an expired approval destroys nothing more
    expect(certs.closed).toEqual([
      { certificateId: CERT_A, status: "partial_refused", destroyed: 1, refused: 1 },
    ]);
    expect(out).toMatchObject({ destroyed: 0, certificatesClosed: 1, requested: 1 });
    expect(inserted[0]).toMatchObject({ documentIds: [D1] });
  });

  it("an EXPIRED approval with nothing destroyed under it is left alone: no close, so nothing is certified that did not happen", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: STALE } });
    await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(certs.closed).toEqual([]);
  });

  it("two overlapping passes cannot file two requests for the same files: the in-flight check is repeated inside the filing transaction", async () => {
    let loads = 0;
    // the first load (the pass start) sees nothing; by the second (inside the filing transaction) the other pass has filed a pending request naming D1
    const { db, inserted } = fakeDb(() =>
      loads++ === 0 ? [] : [{ certificateId: CERT_A, documentIds: [D1] }],
    );
    const docs = documentSeam([D1]);
    const certs = certificateSeam({ [CERT_A]: { status: "pending", createdAt: FRESH } });
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(out).toMatchObject({ requested: 0, destroyed: 0 });
    expect(certs.opened).toEqual([]);
    expect(inserted).toEqual([]);
  });

  it("a request naming a certificate of another class or tenant (absent from the seam) is not acted on", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({}); // the seam reports no state for it
    const out = await purgeMailingFilesForOrg(deps({ db, docs, certs }), ORG);
    expect(docs.destroyed).toEqual([]);
    expect(out).toMatchObject({ destroyed: 0, requested: 1 });
  });

  it("a NEW request larger than the cap is refused whole: nothing requested, nothing destroyed, the pass throws", async () => {
    const { db, inserted } = fakeDb([]);
    const docs = documentSeam([D1, D2, D3]);
    const certs = certificateSeam({});
    await expect(
      purgeMailingFilesForOrg(deps({ db, docs, certs, cap: 2 }), ORG),
    ).rejects.toMatchObject({ name: "MailingFilePurgeRefusedError", code: "PLAN_TOO_LARGE" });
    expect(certs.opened).toEqual([]);
    expect(inserted).toEqual([]);
    expect(docs.destroyed).toEqual([]);
  });

  it("an already approved request still executes while a bigger backlog behind it is refused", async () => {
    const { db } = fakeDb([{ certificateId: CERT_A, documentIds: [D1] }]);
    const docs = documentSeam([D1, D2, D3, GONE]);
    const certs = certificateSeam({ [CERT_A]: { status: "approved", createdAt: FRESH } });
    await expect(
      purgeMailingFilesForOrg(deps({ db, docs, certs, cap: 2 }), ORG),
    ).rejects.toMatchObject({ code: "PLAN_TOO_LARGE" });
    expect(docs.destroyed).toEqual([D1]);
    expect(certs.closed).toEqual([
      { certificateId: CERT_A, status: "executed", destroyed: 1, refused: 0 },
    ]);
  });

  it("the shipped configuration (the code gate closed) is a dry run: it neither files a request nor touches the certificate seam", async () => {
    const { db, inserted } = fakeDb([]);
    const docs = documentSeam([D1]);
    const certs = certificateSeam({});
    const out = await purgeMailingFilesForOrg(
      {
        ...(deps({ db, docs, certs }) as object),
        mailingFilePurge: { execute: true },
      } as never,
      ORG,
    );
    expect(out).toMatchObject({ mode: "dry_run", due: 1, requested: 0, destroyed: 0 });
    expect(certs.opened).toEqual([]);
    expect(inserted).toEqual([]);
    expect(docs.destroyed).toEqual([]);
  });
});
