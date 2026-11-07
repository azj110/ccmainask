import pg from "pg";
import { createServer, type Socket, type AddressInfo } from "node:net";
import { once } from "node:events";
import { withRequestWork } from "@aster/runtime";
import { afterEach, expect, it, vi } from "vitest";
import { SSMClient } from "@aws-sdk/client-ssm";
import { invocationDeadline } from "../src/octa/context.js";
import { loadMetrics } from "../src/octa/data/engine.js";
import { drillSource } from "../src/octa/data/drill.js";
import { createRedshiftSummarySource } from "../src/redshift.js";
const filter = {
  from: "2026-01-01",
  to: "2026-01-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "op",
} as const;
const sources = {
  metrics: () => loadMetrics({ ...filter, unitKeys: [...filter.unitKeys] }),
  drill: () => drillSource("SELECT 1", []),
  summary: () =>
    createRedshiftSummarySource()({ from: filter.from, to: filter.to }),
};
afterEach(() => vi.restoreAllMocks());
// The clock these tests read is virtual and only moves when a test says so. Real time would make them a
// race with the machine: on a busy one the work reaches a 100 ms deadline late, or a 250 ms guard fires first.
// Sockets, pg's stream events and promises stay real.
const VIRTUAL_CLOCK = {
  toFake: ["setTimeout", "clearTimeout", "Date"],
} as Parameters<typeof vi.useFakeTimers>[0];
afterEach(() => void vi.useRealTimers());
/** Lets real I/O and every promise run while the virtual clock stands still. */
const realTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(what: string, done: () => boolean) {
  const start = performance.now();
  while (!done()) {
    if (performance.now() - start > 60_000)
      throw new Error("never happened: " + what);
    await realTurn();
  }
}

it.each(Object.keys(sources) as (keyof typeof sources)[])(
  "%s aborts pending SDK credentials at trusted deadline and rejects late work",
  async (kind) => {
    vi.useFakeTimers(VIRTUAL_CLOCK);
    let signal: AbortSignal | undefined;
    let reject!: (error: Error) => void;
    const send = vi.spyOn(SSMClient.prototype, "send").mockImplementation(((
      _command: unknown,
      options: { abortSignal?: AbortSignal },
    ) => {
      signal = options?.abortSignal;
      return new Promise((_resolve, no) => {
        reject = no;
        signal?.addEventListener("abort", () => no(new Error("aborted")), {
          once: true,
        });
      });
    }) as never);
    let result = "still pending";
    const work = invocationDeadline.run(Date.now() + 100, sources[kind]).then(
      () => (result = "success"),
      () => (result = "rejected"),
    );
    try {
      await until("credential read", () => send.mock.calls.length > 0);
      await vi.advanceTimersByTimeAsync(99);
      await realTurn();
      expect(result).toBe("still pending");
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await until("rejection", () => result !== "still pending");
      expect(result).toBe("rejected");
      expect(signal?.aborted).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      reject?.(new Error("fixture cleanup"));
      await work;
    }
  },
);

it.each(Object.keys(sources) as (keyof typeof sources)[])(
  "%s destroys the actual pg SSL-handshake socket before D, not fixture cleanup",
  async (kind) => {
    const peers = new Set<Socket>();
    let accepted = 0;
    let closedAt = Infinity;
    let sslRequest = false;
    const server = createServer((socket) => {
      accepted++;
      peers.add(socket);
      // Consume SSLRequest, intentionally never negotiate TLS.
      socket.on("data", () => {
        sslRequest = true;
      });
      socket.on("error", () => {});
      socket.on("close", () => {
        peers.delete(socket);
        closedAt = Date.now();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    vi.spyOn(SSMClient.prototype, "send").mockResolvedValue({
      Parameter: {
        Value: JSON.stringify({
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          dbname: "fixture",
          user: "fixture",
          password: "fixture",
        }),
      },
    } as never);
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    const query = vi.spyOn(pg.Client.prototype, "query");
    const end = vi.spyOn(pg.Client.prototype, "end");
    vi.useFakeTimers(VIRTUAL_CLOCK);
    const start = Date.now();
    const D = start + 2000; // trusted 3000ms context minus the unchanged 1000ms reserve
    let result = "still pending";
    const work = invocationDeadline
      .run(D, () => withRequestWork(D - 100, sources[kind]))
      .then(
        () => (result = "success"),
        () => (result = "rejected"),
      );
    try {
      // The handshake is under way: the client has sent its SSLRequest and the server is silent.
      await until("pg handshake", () => accepted === 1 && sslRequest);
      await vi.advanceTimersByTimeAsync(D - 100 - start - 1);
      await realTurn();
      expect(result).toBe("still pending");
      expect(peers.size).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await until("rejection", () => result !== "still pending");
      expect(result).toBe("rejected");
      expect(Date.now()).toBeLessThan(D);
      expect(accepted).toBe(1);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
      expect(end).toHaveBeenCalledTimes(1);
      const client = connect.mock.instances[0] as unknown as {
        connection: { stream: Socket };
      };
      expect(client.connection.stream.destroyed).toBe(true);
      // The peer's close is real I/O. The clock has not moved, so it stands for the deadline, before D.
      await until("peer close", () => peers.size === 0);
      expect(closedAt).toBeLessThan(D);
    } finally {
      for (const peer of peers) peer.destroy();
      await work;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.each(Object.keys(sources) as (keyof typeof sources)[])(
  "%s refuses zero remaining work without any SDK or pg call",
  async (kind) => {
    const send = vi.spyOn(SSMClient.prototype, "send");
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await expect(
      invocationDeadline.run(Date.now(), sources[kind]),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  },
);

it("a timed-out credential promise cannot poison or cancel the next request", async () => {
  vi.useFakeTimers(VIRTUAL_CLOCK);
  const summary = createRedshiftSummarySource({
    query: async () => ({
      opd_billed: 0,
      admissions: 0,
      advised: 0,
      admitted_from_advised: 0,
    }),
  });
  const signals: AbortSignal[] = [];
  const pending: ((value: unknown) => void)[] = [];
  const send = vi.spyOn(SSMClient.prototype, "send").mockImplementation(((
    _cmd: unknown,
    opts: { abortSignal: AbortSignal },
  ) => {
    signals.push(opts.abortSignal);
    return new Promise((resolve) => pending.push(resolve));
  }) as never);
  const range = { from: filter.from, to: filter.to };
  const first = invocationDeadline
    .run(Date.now() + 40, () => summary(range))
    .catch(() => "timeout");
  await until("first credential read", () => signals.length === 1);
  await vi.advanceTimersByTimeAsync(5);
  const second = invocationDeadline.run(Date.now() + 500, () => summary(range));
  await until("second credential read", () => signals.length === 2);
  await vi.advanceTimersByTimeAsync(35);
  expect(await first).toBe("timeout");
  expect(signals[0].aborted).toBe(true);
  expect(signals[1].aborted).toBe(false);
  const auth = {
    Parameter: {
      Value: JSON.stringify({
        host: "fixture",
        port: 5432,
        dbname: "fixture",
        user: "fixture",
        password: "fixture",
      }),
    },
  };
  pending[1](auth);
  expect(await second).toEqual({
    opdBilled: 0,
    admissions: 0,
    advised: 0,
    admittedFromAdvised: 0,
  });
  pending[0]({ Parameter: { Value: "{}" } });
  await realTurn();
  expect(await summary(range)).toEqual({
    opdBilled: 0,
    admissions: 0,
    advised: 0,
    admittedFromAdvised: 0,
  });
  expect(send).toHaveBeenCalledTimes(2);
});
