// `postToVendor`: every vendor call is bounded in time and in bytes, from the request through the end of the response body.
import { describe, expect, it } from "vitest";
import { TransportError } from "../src/dispatch/transports";
import { postToVendor } from "../src/dispatch/vendor-http";

const BASE = {
  vendor: "webpush",
  url: "https://push.example.test/send/1",
  headers: {},
  body: "x",
} as const;

const encoder = new TextEncoder();

/** A response whose headers arrive at once and whose body never ends. */
function stalledBody(status: number, state: { cancelled: boolean }): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("{"));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

describe("postToVendor bounds", () => {
  it("does not wait past its deadline for a success response whose body never ends", async () => {
    const state = { cancelled: false };
    const started = Date.now();
    const res = await postToVendor({
      ...BASE,
      timeoutMs: 150,
      fetch: async () => stalledBody(201, state),
    });
    expect(res.status).toBe(201);
    expect(res.json).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(state.cancelled).toBe(true);
  });

  it("classifies an error status by its status when the body never ends", async () => {
    const state = { cancelled: false };
    const started = Date.now();
    await expect(
      postToVendor({ ...BASE, timeoutMs: 150, fetch: async () => stalledBody(410, state) }),
    ).rejects.toMatchObject({ reason: "webpush_rejected:410", retryable: false });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("stops reading at a byte cap instead of buffering an endless body", async () => {
    let pulls = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(chunk);
      },
    });
    const res = await postToVendor({
      ...BASE,
      timeoutMs: 5000,
      fetch: async () => new Response(endless, { status: 201 }),
    });
    expect(res.status).toBe(201);
    expect(res.json).toBeUndefined();
    expect(pulls).toBeLessThan(100);
  });

  it("still parses a normal JSON body", async () => {
    const res = await postToVendor({
      ...BASE,
      fetch: async () => new Response(JSON.stringify({ ok: 1 }), { status: 201 }),
    });
    expect(res.json).toEqual({ ok: 1 });
  });

  it("never asks the HTTP client to follow a redirect", async () => {
    let seen: RequestInit | undefined;
    await postToVendor({
      ...BASE,
      fetch: async (_url, init) => {
        seen = init;
        return new Response(null, { status: 201 });
      },
    });
    expect(seen?.redirect).toBe("error");
  });

  it("settles a refused destination as terminal, not as a retryable outage", async () => {
    const refusal = Object.assign(new Error("refused"), {
      name: "DestinationRefusedError",
      code: "destination_private",
    });
    const err = await postToVendor({
      ...BASE,
      fetch: async () => {
        throw refusal;
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect(err).toMatchObject({ reason: "webpush_destination_refused", retryable: false });
  });

  it("keeps a network failure retryable", async () => {
    await expect(
      postToVendor({
        ...BASE,
        fetch: async () => {
          throw new Error("ECONNRESET");
        },
      }),
    ).rejects.toMatchObject({ reason: "webpush_unreachable", retryable: true });
  });
});
