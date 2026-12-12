// The app-side check that a tenant's object scope is empty after the storage gateway reports it
// destroyed, and the one naming scheme for that scope. Mocked fetch and a synthetic org id only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrgId } from "@chartwarden/types";
import { describe, expect, it } from "vitest";
import {
  createS3TenantStorageProvisioner,
  deriveTenantBucket,
} from "../src/modules/22-documents/index";
import { createM34ProvisionGateway } from "../src/modules/34-saas-tenant-platform/provision-gateway";

const ORG = "4f84bc52-d63e-49a6-9faf-a79496bed824";
const CONFIG = {
  endpoint: "http://object-store.internal:9000",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
} as const;

function storageWith(respond: () => Response) {
  const urls: string[] = [];
  const fetchImpl = (async (input: unknown) => {
    urls.push(String(input));
    return respond();
  }) as unknown as typeof fetch;
  return { storage: createS3TenantStorageProvisioner(CONFIG, { fetchImpl }), urls };
}

const EMPTY_LISTING = `<ListVersionsResult><IsTruncated>false</IsTruncated></ListVersionsResult>`;
const entry = (tag: "Version" | "DeleteMarker", key: string) =>
  `<${tag}><Key>${key}</Key><VersionId>v1</VersionId></${tag}>`;

describe("tenant scope verification (list after delete)", () => {
  it("counts zero for an empty listing, asking for versions on the tenant bucket", async () => {
    const { storage, urls } = storageWith(() => new Response(EMPTY_LISTING, { status: 200 }));

    await expect(storage.countTenantScopeEntries({ organizationId: ORG })).resolves.toEqual({
      remainingEntries: 0,
    });

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain(`/${deriveTenantBucket(ORG as OrgId)}?`);
    expect(urls[0]).toContain("versions");
  });

  it("counts live versions and delete markers alike", async () => {
    const xml = `<ListVersionsResult>${entry("Version", "documents/a")}${entry("DeleteMarker", "exports/b")}</ListVersionsResult>`;
    const { storage } = storageWith(() => new Response(xml, { status: 200 }));

    await expect(storage.countTenantScopeEntries({ organizationId: ORG })).resolves.toEqual({
      remainingEntries: 2,
    });
  });

  it("treats a missing bucket as empty", async () => {
    const { storage } = storageWith(
      () => new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 }),
    );

    await expect(storage.countTenantScopeEntries({ organizationId: ORG })).resolves.toEqual({
      remainingEntries: 0,
    });
  });

  it("accepts the namespaced listing a real store sends", async () => {
    const xml = `<?xml version="1.0"?><ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated></ListVersionsResult>`;
    const { storage } = storageWith(() => new Response(xml, { status: 200 }));

    await expect(storage.countTenantScopeEntries({ organizationId: ORG })).resolves.toEqual({
      remainingEntries: 0,
    });
  });

  it("counts an entry the parser cannot read instead of calling the bucket empty", async () => {
    const xml = `<ListVersionsResult><Version><VersionId>v1</VersionId></Version></ListVersionsResult>`;
    const { storage } = storageWith(() => new Response(xml, { status: 200 }));

    const { remainingEntries } = await storage.countTenantScopeEntries({ organizationId: ORG });

    expect(remainingEntries).toBeGreaterThan(0);
  });

  it("fails when a 404 does not say the bucket is missing", async () => {
    for (const body of ["", "<html>not found</html>", "<Error><Code>NoSuchKey</Code></Error>"]) {
      const { storage } = storageWith(() => new Response(body, { status: 404 }));
      await expect(storage.countTenantScopeEntries({ organizationId: ORG })).rejects.toThrow(/404/);
    }
  });

  it("fails when a success response is not a version listing", async () => {
    for (const body of ["", "<html>proxy page</html>", "<Error><Code>Odd</Code></Error>"]) {
      const { storage } = storageWith(() => new Response(body, { status: 200 }));
      await expect(storage.countTenantScopeEntries({ organizationId: ORG })).rejects.toThrow(
        /unrecognised listing/,
      );
    }
  });

  it("fails rather than report empty when the listing is refused or the store errors", async () => {
    for (const status of [403, 500, 503]) {
      const { storage } = storageWith(() => new Response("<Error/>", { status }));
      await expect(storage.countTenantScopeEntries({ organizationId: ORG })).rejects.toThrow(
        new RegExp(String(status)),
      );
    }
  });
});

describe("tenant scope naming", () => {
  it("sends the gateway the bucket-derived scope, and the gateway doc says the same", async () => {
    const sent: unknown[] = [];
    const gateway = createM34ProvisionGateway(
      {
        baseUrl: "https://gateway.invalid",
        bearerToken: "x".repeat(32),
        invitationAcceptBaseUrl: "https://app.invalid/accept",
        timeoutMs: 1000,
      },
      {
        async request(input) {
          sent.push(input.body);
          const expectedPrefix = (input.body as { expectedPrefix: string }).expectedPrefix;
          return { status: 200, body: { prefix: expectedPrefix, objectsDeleted: 0 } };
        },
      },
    );

    await gateway.destructionStorage.destroyTenantScope({ organizationId: ORG });

    const bucket = deriveTenantBucket(ORG as OrgId);
    expect((sent[0] as { expectedPrefix: string }).expectedPrefix).toBe(`${bucket}/`);

    const doc = readFileSync(
      join(import.meta.dirname, "../../../deploy/production/PROVISION_GATEWAY.md"),
      "utf8",
    );
    expect(doc).toContain('"expectedPrefix": "tenant-<organizationId>/"');
    expect(doc).not.toContain("tenants/<organizationId>/");
  });
});
