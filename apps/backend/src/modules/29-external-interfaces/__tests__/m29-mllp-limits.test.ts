// M29-T03 (§4.11.3, spec §10 threat table) — the inbound MLLP listener bounds what one peer can make it hold:
// the size of a frame, how long a frame may take to arrive, how many connections a feed serves at once, and how
// many one peer address may open. Every case below uses synthetic frames; nothing carries patient data.
import net from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ConnectionGate,
  DEFAULT_LISTENER_LIMITS,
  type MllpConnectionDeps,
  type MllpSocket,
  type SupervisorFeedDescriptor,
  createTlsListenerRegistry,
  handleMllpConnection,
} from "../listener";
import {
  MLLP_CR,
  MLLP_FS,
  MLLP_MAX_FRAME_BYTES,
  MLLP_VT,
  MllpFrameBuffer,
  MllpFramingError,
  encodeMllpFrame,
} from "../listener/mllp-framing";

const MSH = "MSH|^~\\&|SENDAPP|SENDFAC|RECVAPP|RECVFAC|20260802120000||ADT^A01|MSGID1|P|2.5.1\r";
const start = (): Buffer => Buffer.from([MLLP_VT]);
const end = (): Buffer => Buffer.from([MLLP_FS, MLLP_CR]);

describe("frame size cap", () => {
  it("is the 8 MiB the module spec requires", () => {
    expect(MLLP_MAX_FRAME_BYTES).toBe(8 * 1024 * 1024);
  });

  it("refuses a frame that keeps growing without a terminator", () => {
    const buf = new MllpFrameBuffer(1024);
    buf.append(Buffer.concat([start(), Buffer.alloc(1000, 0x41)]));
    expect(buf.drain()).toEqual([]);
    buf.append(Buffer.alloc(100, 0x41));
    expect(() => buf.drain()).toThrow(MllpFramingError);
    expect(buf.pendingBytes).toBe(0);
  });

  it("refuses a complete frame whose payload is over the cap", () => {
    const buf = new MllpFrameBuffer(1024);
    buf.append(Buffer.concat([start(), Buffer.alloc(1025, 0x41), end()]));
    expect(() => buf.drain()).toThrow(/maximum size/);
  });

  it("never reserves more than the cap plus one byte while a frame is still arriving", () => {
    const buf = new MllpFrameBuffer(1000);
    buf.append(Buffer.concat([start(), Buffer.alloc(299, 0x41)]));
    buf.append(Buffer.alloc(300, 0x41));
    buf.append(Buffer.alloc(300, 0x41));
    expect((buf as unknown as { store: Buffer }).store.length).toBeLessThanOrEqual(1001);
  });

  it("accepts a payload of exactly the cap, delivered in many chunks", () => {
    const buf = new MllpFrameBuffer(1024);
    const payload = "A".repeat(1024);
    const bytes = encodeMllpFrame(payload);
    for (let at = 0; at < bytes.length; at += 100) {
      buf.append(bytes.subarray(at, at + 100));
      const frames = buf.drain();
      if (at + 100 >= bytes.length) expect(frames).toEqual([payload]);
      else expect(frames).toEqual([]);
    }
    expect(buf.pendingBytes).toBe(0);
  });

  describe("a payload of exactly the cap, wherever TCP splits it", () => {
    const LIMIT = 4;
    /** Feeds `chunks` in order, draining after each; reports the frames delivered and whether the buffer refused the stream. */
    function feed(chunks: readonly Buffer[]): { frames: string[]; refused: boolean } {
      const buf = new MllpFrameBuffer(LIMIT);
      const frames: string[] = [];
      for (const chunk of chunks) {
        buf.append(chunk);
        try {
          frames.push(...buf.drain());
        } catch (err) {
          if (!(err instanceof MllpFramingError)) throw err;
          return { frames, refused: true };
        }
      }
      return { frames, refused: false };
    }
    const frameOf = (payload: string): Buffer => encodeMllpFrame(payload);
    /** Every way to cut `bytes` into two chunks, plus the cut into single bytes. */
    const splits = (bytes: Buffer): Buffer[][] => [
      ...Array.from({ length: bytes.length - 1 }, (_, i) => [
        bytes.subarray(0, i + 1),
        bytes.subarray(i + 1),
      ]),
      Array.from(bytes, (_, i) => bytes.subarray(i, i + 1)),
    ];

    it("accepts it in one chunk", () => {
      expect(feed([frameOf("1234")])).toEqual({ frames: ["1234"], refused: false });
    });

    it("accepts it when the terminator is split before <CR>", () => {
      const bytes = frameOf("1234");
      expect(feed([bytes.subarray(0, -1), bytes.subarray(-1)])).toEqual({
        frames: ["1234"],
        refused: false,
      });
    });

    it("accepts it when the terminator is split right after the payload, before <FS>", () => {
      const bytes = frameOf("1234");
      expect(feed([bytes.subarray(0, -2), bytes.subarray(-2)])).toEqual({
        frames: ["1234"],
        refused: false,
      });
    });

    it("accepts it at every two-way split and when it arrives a byte at a time", () => {
      for (const chunks of splits(frameOf("1234"))) {
        expect(feed(chunks), JSON.stringify(chunks.map((c) => c.length))).toEqual({
          frames: ["1234"],
          refused: false,
        });
      }
    });

    it("leaves nothing buffered once the frame is delivered", () => {
      const bytes = frameOf("1234");
      const buf = new MllpFrameBuffer(LIMIT);
      buf.append(bytes.subarray(0, -1));
      expect(buf.drain()).toEqual([]);
      buf.append(bytes.subarray(-1));
      expect(buf.drain()).toEqual(["1234"]);
      expect(buf.pendingBytes).toBe(0);
    });

    it("refuses one byte more in one chunk and at every split", () => {
      const bytes = frameOf("12345");
      expect(feed([bytes])).toEqual({ frames: [], refused: true });
      for (const chunks of splits(bytes)) {
        expect(feed(chunks), JSON.stringify(chunks.map((c) => c.length))).toEqual({
          frames: [],
          refused: true,
        });
      }
    });

    it("refuses an over-cap payload as soon as its <FS> arrives, without waiting for <CR>", () => {
      const buf = new MllpFrameBuffer(LIMIT);
      buf.append(Buffer.concat([start(), Buffer.from("12345"), Buffer.from([MLLP_FS])]));
      expect(() => buf.drain()).toThrow(/maximum size/);
      expect(buf.pendingBytes).toBe(0);
    });

    it("still bounds a frame whose terminator never arrives", () => {
      const buf = new MllpFrameBuffer(LIMIT);
      buf.append(Buffer.concat([start(), Buffer.from("1234")]));
      expect(buf.drain()).toEqual([]);
      buf.append(Buffer.from("5"));
      expect(() => buf.drain()).toThrow(/maximum size/);
    });

    it("holds an exact-cap payload whose <FS> arrived while <CR> is missing, and no more than that", () => {
      const buf = new MllpFrameBuffer(LIMIT);
      buf.append(Buffer.concat([start(), Buffer.from("1234"), Buffer.from([MLLP_FS])]));
      expect(buf.drain()).toEqual([]);
      expect(buf.pendingBytes).toBe(LIMIT + 2);
    });

    it("delivers a second frame that follows an exact-cap frame split at <CR>", () => {
      const first = frameOf("1234");
      const second = frameOf("ab");
      expect(
        feed([
          first.subarray(0, -1),
          Buffer.concat([first.subarray(-1), second.subarray(0, 2)]),
          second.subarray(2),
        ]),
      ).toEqual({ frames: ["1234", "ab"], refused: false });
    });
  });

  it("finds a terminator whose <FS> and <CR> arrive in different chunks", () => {
    const buf = new MllpFrameBuffer();
    buf.append(Buffer.concat([start(), Buffer.from(MSH), Buffer.from([MLLP_FS])]));
    expect(buf.drain()).toEqual([]);
    buf.append(Buffer.from([MLLP_CR]));
    expect(buf.drain()).toEqual([MSH]);
  });

  it("keeps reading after a frame and parses the next one that started in the same chunk", () => {
    const buf = new MllpFrameBuffer(64);
    const first = encodeMllpFrame("one");
    const second = encodeMllpFrame("two");
    buf.append(Buffer.concat([first, second.subarray(0, 3)]));
    expect(buf.drain()).toEqual(["one"]);
    buf.append(second.subarray(3));
    expect(buf.drain()).toEqual(["two"]);
  });

  it("handles a large frame under the default cap", () => {
    const buf = new MllpFrameBuffer();
    const payload = `${MSH}${"X".repeat(6 * 1024 * 1024)}`;
    const bytes = encodeMllpFrame(payload);
    let frames: string[] = [];
    for (let at = 0; at < bytes.length; at += 64 * 1024) {
      buf.append(bytes.subarray(at, at + 64 * 1024));
      frames = buf.drain();
    }
    expect(frames).toHaveLength(1);
    expect(frames[0]?.length).toBe(payload.length);
  });
});

type Handler = (arg?: unknown) => void;
function fakeSocket() {
  const handlers = new Map<string, Handler[]>();
  const socket = {
    remoteAddress: "203.0.113.9",
    on: (event: string, listener: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), listener]);
    },
    write: vi.fn(),
    destroy: vi.fn(),
    setTimeout: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  };
  const emit = (event: string, arg?: unknown) => {
    for (const h of handlers.get(event) ?? []) h(arg);
  };
  return { socket: socket as unknown as MllpSocket & typeof socket, emit };
}

const feed: SupervisorFeedDescriptor = {
  id: "feed-limits-1",
  organizationId: "org-1",
  kind: "adt_inbound",
  displayName: "Synthetic ADT",
  port: 0,
  protocol: "mllp_plain",
  status: "active",
  baaContractRef: "baa-1",
  sendingFacilityAllowlist: ["SENDFAC"],
};

function connectionDeps(over: Partial<MllpConnectionDeps> = {}) {
  const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const deps: MllpConnectionDeps = {
    sink: {
      isDuplicate: async () => false,
      ingest: async () => "aa",
      recordRejected: async () => undefined,
    },
    mintAckControlId: () => "ACK-1",
    now: () => new Date("2026-08-02T12:00:00Z"),
    hl7Timestamp: () => "20260802120000",
    readTimeoutMs: 60_000,
    log: (_level, event, fields) => {
      logs.push({ event, fields });
    },
    ...over,
  };
  return { deps, logs };
}

describe("a connection that sends too much, or too slowly", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is closed when a frame grows past the cap, with a log line that carries no frame content", async () => {
    const { socket, emit } = fakeSocket();
    const { deps, logs } = connectionDeps({ maxFrameBytes: 256 });
    handleMllpConnection(socket, feed, deps);
    emit("data", Buffer.concat([start(), Buffer.from(MSH), Buffer.alloc(300, 0x41)]));
    await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalled());
    const refusal = logs.find((l) => l.event === "hl7.listener.framing_error");
    expect(refusal?.fields.feedId).toBe("feed-limits-1");
    expect(JSON.stringify(logs)).not.toContain("SENDFAC");
    expect(socket.write).not.toHaveBeenCalled();
  });

  it("is closed when a frame is still incomplete one read-timeout after its first byte, even if bytes keep arriving", () => {
    vi.useFakeTimers();
    const { socket, emit } = fakeSocket();
    const { deps, logs } = connectionDeps({ readTimeoutMs: 60_000 });
    handleMllpConnection(socket, feed, deps);
    emit("data", Buffer.concat([start(), Buffer.from("MSH|")]));
    for (let elapsed = 0; elapsed < 50_000; elapsed += 10_000) {
      vi.advanceTimersByTime(10_000);
      emit("data", Buffer.from("x"));
    }
    expect(socket.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_001);
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(logs.map((l) => l.event)).toContain("hl7.listener.frame_deadline");
  });

  it("starts the deadline of a partial next frame when reading resumes, not while earlier frames are still being ingested", async () => {
    vi.useFakeTimers();
    const { socket, emit } = fakeSocket();
    let finishIngest: (() => void) | undefined;
    const { deps } = connectionDeps({
      readTimeoutMs: 60_000,
      sink: {
        isDuplicate: async () => false,
        ingest: () =>
          new Promise<"aa">((resolve) => {
            finishIngest = () => resolve("aa");
          }),
        recordRejected: async () => undefined,
      },
    });
    handleMllpConnection(socket, feed, deps);
    emit("data", Buffer.concat([encodeMllpFrame(MSH), start(), Buffer.from("MSH|")]));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(socket.destroy).not.toHaveBeenCalled();
    finishIngest?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.resume).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("does not close a connection whose frames complete in time", async () => {
    vi.useFakeTimers();
    const { socket, emit } = fakeSocket();
    const { deps } = connectionDeps({ readTimeoutMs: 60_000 });
    handleMllpConnection(socket, feed, deps);
    emit("data", encodeMllpFrame(MSH));
    await vi.waitFor(() => expect(socket.write).toHaveBeenCalledTimes(1));
    vi.advanceTimersByTime(10 * 60_000);
    expect(socket.destroy).not.toHaveBeenCalled();
  });

  it("closes only that connection when its socket reports an error (a reset must not end the listener)", () => {
    const { socket, emit } = fakeSocket();
    const { deps, logs } = connectionDeps();
    handleMllpConnection(socket, feed, deps);
    emit("error");
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(logs.map((l) => l.event)).toContain("hl7.listener.socket_error");
    expect(JSON.stringify(logs)).not.toContain("SENDFAC");
  });

  it("is closed when it sends frames but does not read the ACKs, instead of buffering them without bound", async () => {
    const { socket, emit } = fakeSocket();
    const { deps, logs } = connectionDeps();
    handleMllpConnection(socket, feed, deps);
    Object.assign(socket, { writableLength: 1024 * 1024 });
    emit("data", encodeMllpFrame(MSH));
    await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalledTimes(1));
    expect(logs.map((l) => l.event)).toContain("hl7.listener.ack_backlog");
  });

  it("stops reading while a frame is being processed, so pipelined frames cannot pile up in memory", async () => {
    const { socket, emit } = fakeSocket();
    const { deps } = connectionDeps();
    handleMllpConnection(socket, feed, deps);
    emit("data", encodeMllpFrame(MSH));
    expect(socket.pause).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(socket.resume).toHaveBeenCalledTimes(1));
    expect(socket.write).toHaveBeenCalledTimes(1);
  });
});

describe("ConnectionGate", () => {
  const limits = { maxConnections: 3, maxConnectionsPerIp: 2, maxConnectionsPerIpPerMinute: 4 };

  it("defaults: 16 per feed (spec), 100 a minute per peer (spec), and a conservative per-peer cap", () => {
    expect(DEFAULT_LISTENER_LIMITS.maxConnections).toBe(16);
    expect(DEFAULT_LISTENER_LIMITS.maxConnectionsPerIpPerMinute).toBe(100);
    expect(DEFAULT_LISTENER_LIMITS.maxConnectionsPerIp).toBeGreaterThan(0);
    expect(DEFAULT_LISTENER_LIMITS.maxConnectionsPerIp).toBeLessThan(
      DEFAULT_LISTENER_LIMITS.maxConnections,
    );
  });

  it("admits up to the per-peer cap, refuses the next, and admits again after a release", () => {
    const gate = new ConnectionGate(limits);
    expect(gate.admit("198.51.100.1")).toBeNull();
    expect(gate.admit("198.51.100.1")).toBeNull();
    expect(gate.admit("198.51.100.1")).toBe("per_ip_concurrent");
    gate.release("198.51.100.1");
    expect(gate.admit("198.51.100.1")).toBeNull();
  });

  it("refuses past the feed-wide cap whichever peers hold the slots", () => {
    const gate = new ConnectionGate(limits);
    expect(gate.admit("198.51.100.1")).toBeNull();
    expect(gate.admit("198.51.100.2")).toBeNull();
    expect(gate.admit("198.51.100.3")).toBeNull();
    expect(gate.admit("198.51.100.4")).toBe("feed_capacity");
    expect(gate.open).toBe(3);
  });

  it("counts a refused connection as not held", () => {
    const gate = new ConnectionGate(limits);
    gate.admit("198.51.100.1");
    gate.admit("198.51.100.1");
    gate.admit("198.51.100.1");
    gate.release("198.51.100.1");
    gate.release("198.51.100.1");
    expect(gate.open).toBe(0);
  });

  it("limits how fast one peer may open connections, per minute, and recovers when the window passes", () => {
    let now = 1_000_000;
    const gate = new ConnectionGate(
      { maxConnections: 100, maxConnectionsPerIp: 100, maxConnectionsPerIpPerMinute: 4 },
      () => now,
    );
    for (let i = 0; i < 4; i++) {
      expect(gate.admit("198.51.100.1")).toBeNull();
      gate.release("198.51.100.1");
    }
    expect(gate.admit("198.51.100.1")).toBe("per_ip_rate");
    expect(gate.admit("198.51.100.2")).toBeNull();
    now += 60_001;
    expect(gate.admit("198.51.100.1")).toBeNull();
  });

  it("treats the IPv4-mapped form of an address as the same peer", () => {
    const gate = new ConnectionGate(limits);
    expect(gate.admit("::ffff:198.51.100.1")).toBeNull();
    expect(gate.admit("198.51.100.1")).toBeNull();
    expect(gate.admit("::ffff:198.51.100.1")).toBe("per_ip_concurrent");
  });
});

describe("the real listener registry, on real sockets", () => {
  const registries: Array<ReturnType<typeof createTlsListenerRegistry>> = [];
  const clients: net.Socket[] = [];
  afterEach(async () => {
    for (const c of clients.splice(0)) c.destroy();
    for (const r of registries.splice(0)) await r.stop(feed.id, "shutdown");
  });

  async function freePort(): Promise<number> {
    const probe = net.createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    return port;
  }

  async function startFeed(
    limits: { maxConnections: number; maxConnectionsPerIp: number },
    maxFrameBytes = 4096,
  ) {
    const port = await freePort();
    const { deps, logs } = connectionDeps({ maxFrameBytes, readTimeoutMs: 30_000 });
    const reg = createTlsListenerRegistry({
      loadCredential: async () => {
        throw new Error("unused");
      },
      connectionDeps: () => deps,
      log: (_level, event, fields) => {
        logs.push({ event, fields });
      },
      allowPlainProtocol: true,
      limits,
    });
    registries.push(reg);
    await reg.start({ ...feed, port });
    return { port, logs };
  }

  const open = (port: number): Promise<net.Socket> =>
    new Promise((resolve, reject) => {
      const s = net.connect({ port, host: "127.0.0.1" });
      clients.push(s);
      s.once("connect", () => resolve(s));
      s.once("error", reject);
    });
  const closed = (s: net.Socket): Promise<void> =>
    new Promise((resolve) => {
      if (s.destroyed) return resolve();
      s.once("close", () => resolve());
      s.on("error", () => undefined);
    });

  it("closes the connection that exceeds the per-peer cap and keeps serving the ones within it", async () => {
    const { port, logs } = await startFeed({ maxConnections: 16, maxConnectionsPerIp: 2 });
    const a = await open(port);
    const b = await open(port);
    const c = await open(port);
    await closed(c);
    expect(a.destroyed).toBe(false);
    expect(b.destroyed).toBe(false);
    const refusal = logs.find((l) => l.event === "hl7.listener.connection_refused");
    expect(refusal?.fields).toMatchObject({ feedId: "feed-limits-1", reason: "per_ip_concurrent" });
    // a slot frees up when a connection closes
    a.destroy();
    await closed(a);
    await vi.waitFor(async () => {
      const d = await open(port);
      await new Promise((r) => setTimeout(r, 50));
      expect(d.destroyed).toBe(false);
    });
  });

  it("closes the connection that exceeds the feed-wide cap", async () => {
    const { port, logs } = await startFeed({ maxConnections: 1, maxConnectionsPerIp: 5 });
    const a = await open(port);
    const b = await open(port);
    await closed(b);
    expect(a.destroyed).toBe(false);
    expect(logs.some((l) => l.fields.reason === "feed_capacity")).toBe(true);
  });

  it("closes a peer that streams an unterminated frame past the cap", async () => {
    const { port } = await startFeed({ maxConnections: 16, maxConnectionsPerIp: 4 }, 2048);
    const s = await open(port);
    s.on("error", () => undefined);
    s.write(Buffer.concat([start(), Buffer.alloc(4096, 0x41)]));
    await closed(s);
    expect(s.destroyed).toBe(true);
  });

  it("still answers a well-formed frame", async () => {
    const { port } = await startFeed({ maxConnections: 16, maxConnectionsPerIp: 4 });
    const s = await open(port);
    const reply = new Promise<string>((resolve) =>
      s.once("data", (d: Buffer) => resolve(d.toString("utf8"))),
    );
    s.write(encodeMllpFrame(MSH));
    expect(await reply).toContain("MSA|AA|MSGID1");
  });
});
