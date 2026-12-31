// The receipt id the ingest code seals a DoseSpot webhook body to is the id it inserts the row with. No database: the org
// transaction is replaced by a recorder, and the insert reports a duplicate so no handler runs. All values are synthetic.
import { randomUUID } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import { describe, expect, it, vi } from "vitest";
import type { WebhookBodyCipher } from "../src/modules/12-dosespot/webhooks/body-crypto";
import { ingestDoseSpotWebhook } from "../src/modules/12-dosespot/webhooks/ingest";
import { FakeDoseSpotWebhookSender } from "./_fake-dosespot-vendor";

const inserted: Array<Record<string, unknown>> = [];

vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: async (_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          inserted.push(row);
          return { onConflictDoNothing: () => ({ returning: async () => [] }) };
        },
      }),
    }),
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const SECRET = "unit-test-secret-0123456789abcdef";

describe("ingestDoseSpotWebhook receipt id", () => {
  it("seals the body to the same id it inserts the receipt with", async () => {
    const sealedFor: string[] = [];
    const cipher: WebhookBodyCipher = {
      scheme: "bound",
      encrypt: async (_org, rowId) => {
        sealedFor.push(rowId);
        return { cipher: "v2.synthetic", dekRef: "k1" };
      },
      decrypt: async () => "",
    };
    const sender = new FakeDoseSpotWebhookSender(SECRET);
    const delivery = sender.delivery({
      dosespot_event_id: `ev-${randomUUID()}`,
      organization_id: ORG,
      event_type: "script_status_update",
      occurred_at: "2026-09-29T00:00:00Z",
      payload: { dosespot_prescription_id: "rx-1", status: "Sent" },
    });

    const verdict = await ingestDoseSpotWebhook(
      {
        db: {} as DbClient,
        outbox: { publish: async () => undefined },
        secrets: { isConfigured: () => true, resolve: async () => SECRET },
        cipher,
      },
      {
        rawBody: delivery.rawBody,
        signatureHeader: delivery.headers["x-dosespot-signature"],
        timestampHeader: delivery.headers["x-dosespot-timestamp"],
      },
    );

    expect(verdict.kind).toBe("duplicate");
    expect(sealedFor).toHaveLength(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.id).toBe(sealedFor[0]);
    expect(inserted[0]?.rawBodyCipher).toBe("v2.synthetic");
    expect(inserted[0]?.rawBodyDek).toBe("k1");
  });
});
