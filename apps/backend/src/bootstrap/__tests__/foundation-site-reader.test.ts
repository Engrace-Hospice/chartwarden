import type { DbClient } from "@chartwarden/db";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  type FoundationSiteReader,
  buildFoundationSiteReader,
  soleDefaultLocation,
} from "../foundation-site-reader";

describe("soleDefaultLocation", () => {
  it("defaults to the only active location", () => {
    expect(soleDefaultLocation([{ id: "a", status: "active" }])).toBe("a");
  });

  it("does not pick between several active locations", () => {
    const rows = [
      { id: "ipu", status: "active" },
      { id: "main", status: "active" },
    ];
    expect(soleDefaultLocation(rows)).toBeNull();
  });

  it("falls back to a single created location when none is active", () => {
    expect(soleDefaultLocation([{ id: "c", status: "created" }])).toBe("c");
  });

  it("prefers the one active location over created ones", () => {
    const rows = [
      { id: "c", status: "created" },
      { id: "a", status: "active" },
    ];
    expect(soleDefaultLocation(rows)).toBe("a");
  });

  it("is null with no candidates", () => {
    expect(soleDefaultLocation([])).toBeNull();
  });
});

describe("Claim.MD internal site ownership reads", () => {
  it("reads provider billing identity in-org and holds the row FOR SHARE while a financial write uses it", async () => {
    const calls: string[] = [];
    const tx = {
      select(fields: Record<string, unknown>) {
        expect(Object.keys(fields)).toEqual(["npi", "taxIdSealed"]);
        return {
          from() {
            calls.push("from-provider");
            return this;
          },
          where(predicate: unknown) {
            calls.push("org-and-provider-scope");
            const query = new PgDialect().sqlToQuery(predicate as SQL);
            expect(query.params).toEqual(["synthetic-provider", "synthetic-org"]);
            return this;
          },
          for(mode: string) {
            expect(mode).toBe("share");
            calls.push("lock-provider-identity");
            return this;
          },
          async limit(count: number) {
            expect(count).toBe(1);
            return [{ npi: "1234567893", taxIdSealed: "synthetic-sealed-tin" }];
          },
        };
      },
    } as unknown as DbClient;

    const identity = await buildFoundationSiteReader().providerEntityBillingIdentityForPosting(
      tx,
      "synthetic-org",
      "synthetic-provider",
    );

    expect(identity).toEqual({ npi: "1234567893", taxIdSealed: "synthetic-sealed-tin" });
    expect(calls).toEqual(["from-provider", "org-and-provider-scope", "lock-provider-identity"]);
  });

  it("resolves locked location state and timezone only through the organization-owned provider", async () => {
    const calls: string[] = [];
    const tx = {
      select(fields: Record<string, unknown>) {
        expect(Object.keys(fields)).toEqual(["providerEntityId", "state", "timeZone", "status"]);
        return {
          from() {
            calls.push("from-location");
            return this;
          },
          innerJoin() {
            calls.push("join-provider");
            return this;
          },
          where() {
            calls.push("org-and-location-scope");
            return this;
          },
          for(mode: string, options: { readonly of: readonly unknown[] }) {
            expect(mode).toBe("share");
            expect(options.of).toHaveLength(2);
            calls.push("lock-location-and-provider");
            return this;
          },
          async limit(count: number) {
            expect(count).toBe(1);
            return [
              {
                providerEntityId: "synthetic-provider",
                state: "OR",
                timeZone: "America/Los_Angeles",
                status: "active",
              },
            ];
          },
        };
      },
    } as unknown as DbClient;
    const facts = await buildFoundationSiteReader().locationSiteFacts(
      tx,
      "synthetic-org",
      "synthetic-location",
    );
    expect(facts).toEqual({
      providerEntityId: "synthetic-provider",
      state: "OR",
      timeZone: "America/Los_Angeles",
      status: "active",
    });
    expect(calls).toEqual([
      "from-location",
      "join-provider",
      "org-and-location-scope",
      "lock-location-and-provider",
    ]);
  });

  it("returns only provider and location ownership facts from the caller's transaction", async () => {
    const selected: string[][] = [];
    const tx = {
      select(fields: Record<string, unknown>) {
        selected.push(Object.keys(fields));
        const rows =
          "organizationId" in fields
            ? [{ id: "synthetic-provider", organizationId: "synthetic-org" }]
            : [{ id: "synthetic-location", providerEntityId: "synthetic-provider" }];
        return {
          from() {
            return this;
          },
          where: async () => rows,
        };
      },
    } as unknown as DbClient;
    const reader = buildFoundationSiteReader();
    expect(await reader.providerEntityOwners(tx, ["synthetic-provider"])).toEqual([
      { id: "synthetic-provider", organizationId: "synthetic-org" },
    ]);
    expect(await reader.locationOwners(tx, ["synthetic-location"])).toEqual([
      { id: "synthetic-location", providerEntityId: "synthetic-provider" },
    ]);
    expect(selected).toEqual([
      ["id", "organizationId"],
      ["id", "providerEntityId"],
    ]);
    expect(await reader.providerEntityOwners(tx, [])).toEqual([]);
    expect(await reader.locationOwners(tx, [])).toEqual([]);
    expect(selected).toHaveLength(2);
  });
});

describe("organization-scoped provider-entity reads bind the organization in their predicate", () => {
  const ORG_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const PROVIDER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const LOCATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const ORGANIZATION_COLUMN = /"provider_entity"\."organization_id" = \$(\d+)/;

  interface Terminal extends Promise<unknown[]> {
    limit(count: number): Promise<unknown[]>;
    for(): Terminal;
  }
  interface Chain {
    from(): Chain;
    innerJoin(): Chain;
    where(predicate: unknown): Terminal;
  }

  /** A transaction double that records every `where()` argument and returns no rows. */
  function recordingTx() {
    const predicates: unknown[] = [];
    const terminal = (): Terminal =>
      Object.assign(Promise.resolve<unknown[]>([]), {
        limit: async () => [],
        for: terminal,
      });
    const chain: Chain = {
      from: () => chain,
      innerJoin: () => chain,
      where(predicate) {
        predicates.push(predicate);
        return terminal();
      },
    };
    const tx = { select: () => chain, selectDistinct: () => chain } as unknown as DbClient;
    return { tx, predicates };
  }

  /** The value bound to `provider_entity.organization_id` in a rendered predicate, or undefined. */
  function boundOrganizationId(predicate: unknown): { sql: string; value: unknown } {
    const query = new PgDialect().sqlToQuery(predicate as SQL);
    const placeholder = ORGANIZATION_COLUMN.exec(query.sql)?.[1];
    return {
      sql: query.sql,
      value: placeholder === undefined ? undefined : query.params[Number(placeholder) - 1],
    };
  }

  const reads: readonly (readonly [
    string,
    (reader: FoundationSiteReader, tx: DbClient) => Promise<unknown>,
  ])[] = [
    ["locationSiteFacts", (reader, tx) => reader.locationSiteFacts(tx, ORG_ID, LOCATION_ID)],
    [
      "allLocationsOpenInOrg",
      (reader, tx) => reader.allLocationsOpenInOrg(tx, ORG_ID, [LOCATION_ID]),
    ],
    [
      "providerEntityIdentifiers",
      (reader, tx) => reader.providerEntityIdentifiers(tx, ORG_ID, PROVIDER_ID),
    ],
    [
      "providerEntitySubmissionProfile",
      (reader, tx) => reader.providerEntitySubmissionProfile(tx, ORG_ID, PROVIDER_ID),
    ],
    [
      "providerEntityLegalName",
      (reader, tx) => reader.providerEntityLegalName(tx, ORG_ID, PROVIDER_ID),
    ],
    [
      "providerEntityBillingFacts",
      (reader, tx) => reader.providerEntityBillingFacts(tx, ORG_ID, PROVIDER_ID),
    ],
  ];

  it.each(reads)("%s filters on the caller's organization id", async (_name, read) => {
    const { tx, predicates } = recordingTx();

    await read(buildFoundationSiteReader(), tx);

    expect(predicates).toHaveLength(1);
    const { sql, value } = boundOrganizationId(predicates[0]);
    expect(sql).toMatch(ORGANIZATION_COLUMN);
    expect(value).toBe(ORG_ID);
  });

  it("binds a different organization id when the caller passes one, never a fixed or missing value", async () => {
    const otherOrg = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const { tx, predicates } = recordingTx();

    await buildFoundationSiteReader().providerEntityLegalName(tx, otherOrg, PROVIDER_ID);

    expect(boundOrganizationId(predicates[0]).value).toBe(otherOrg);
  });

  it("keeps the entity and location scoping beside the organization predicate", async () => {
    const { tx, predicates } = recordingTx();
    const reader = buildFoundationSiteReader();

    await reader.providerEntityIdentifiers(tx, ORG_ID, PROVIDER_ID);
    await reader.locationSiteFacts(tx, ORG_ID, LOCATION_ID);
    await reader.allLocationsOpenInOrg(tx, ORG_ID, [LOCATION_ID]);

    const params = predicates.map(
      (predicate) => new PgDialect().sqlToQuery(predicate as SQL).params,
    );
    expect(params[0]).toEqual(expect.arrayContaining([PROVIDER_ID, ORG_ID]));
    expect(params[1]).toEqual(expect.arrayContaining([LOCATION_ID, ORG_ID]));
    expect(params[2]).toEqual(expect.arrayContaining([LOCATION_ID, ORG_ID, "closed"]));
  });
});
