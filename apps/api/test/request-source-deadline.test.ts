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
it.each(Object.keys(sources) as (keyof typeof sources)[])(
  "%s aborts pending SDK credentials at trusted deadline and rejects late work",
  async (kind) => {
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
    const work = invocationDeadline.run(Date.now() + 100, sources[kind]).then(
      () => "success",
      () => "rejected",
    );
    try {
      const result = await Promise.race([
        work,
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("still pending"), 250),
        ),
      ]);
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
    const server = createServer((socket) => {
      accepted++;
      peers.add(socket);
      socket.on("data", () => {}); // Consume SSLRequest, intentionally never negotiate TLS.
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
    const start = Date.now();
    const D = start + 2000; // trusted 3000ms context minus the unchanged 1000ms reserve
    try {
      const result = await invocationDeadline
        .run(D, () => withRequestWork(D - 100, sources[kind]))
        .then(
          () => "success",
          () => "rejected",
        );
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
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peers.size).toBe(0);
      expect(closedAt).toBeLessThan(D);
    } finally {
      for (const peer of peers) peer.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  5000,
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
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = invocationDeadline.run(Date.now() + 500, () => summary(range));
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
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await summary(range)).toEqual({
    opdBilled: 0,
    admissions: 0,
    advised: 0,
    admittedFromAdvised: 0,
  });
  expect(send).toHaveBeenCalledTimes(2);
});
