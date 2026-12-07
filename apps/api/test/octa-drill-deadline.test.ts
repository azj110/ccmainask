import { EventEmitter, once } from "node:events";
import { createServer, type Socket, type AddressInfo } from "node:net";
import { SSMClient } from "@aws-sdk/client-ssm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportWork } from "../src/octa/context.js";
import { drillSource, loadDrill } from "../src/octa/data/drill.js";

const db = vi.hoisted(() => ({
  credentials: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
  clients: [] as EventEmitter[],
  configs: [] as Record<string, unknown>[],
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: db.credentials,
}));
vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      constructor(config: Record<string, unknown>) {
        super();
        db.configs.push(config);
        db.clients.push(this);
      }
      connect = db.connect;
      query = db.query;
      end = db.end;
    },
  },
}));
const filter = {
  from: "2026-03-01",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
} as const;
const load = () =>
  loadDrill(
    { ...filter, unitKeys: [...filter.unitKeys] },
    "lost",
    1,
    10,
    false,
  );
const credentials = {
  host: "fixture",
  port: 5439,
  dbname: "fixture",
  user: "fixture",
  password: "fixture",
};
beforeEach(() => {
  vi.useFakeTimers();
  db.clients.length = db.configs.length = 0;
  db.credentials.mockReset().mockResolvedValue(credentials);
  db.connect.mockReset().mockResolvedValue(undefined);
  db.query.mockReset().mockResolvedValue({ rows: [] });
  db.end.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
});
it("does not end a source read when its deadline timer wakes early", async () => {
  db.query.mockImplementation(() => new Promise(() => {}));
  const schedule = globalThis.setTimeout;
  const early = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementationOnce((callback, delay, ...args) =>
      schedule(callback, Number(delay) - 1, ...args),
    );
  const promise = exportWork.run(
    { deadline: Date.now() + 100, signal: new AbortController().signal },
    load,
  );
  early.mockRestore();
  await vi.advanceTimersByTimeAsync(99);
  expect(db.end).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect((await promise).status).toBe("unavailable");
  expect(db.end).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["reject", "stall"])(
  "does not return rows when cleanup %s",
  async (mode) => {
    if (mode === "reject")
      db.end.mockRejectedValue(new Error("cleanup failed"));
    else db.end.mockImplementation(() => new Promise(() => {}));
    const promise = exportWork.run(
      { deadline: Date.now() + 100, signal: new AbortController().signal },
      load,
    );
    await vi.advanceTimersByTimeAsync(100);
    expect((await promise).status).toBe("unavailable");
    expect(db.end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("passes credential cancellation to the actual AWS SDK send seam", async () => {
  const actual =
    await vi.importActual<typeof import("../src/redshift.js")>(
      "../src/redshift.js",
    );
  const send = vi.spyOn(SSMClient.prototype, "send").mockResolvedValue({
    Parameter: { Value: JSON.stringify(credentials) },
  } as never);
  try {
    const controller = new AbortController();
    expect(await actual.loadRedshiftCredentials(controller.signal)).toEqual(
      credentials,
    );
    expect(send.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
  } finally {
    send.mockRestore();
  }
});
it.each(["connect", "query"])(
  "installed pg end closes a real loopback socket during stalled %s (protocol fixture only)",
  async (phase) => {
    vi.useRealTimers();
    const { default: realPg } =
      await vi.importActual<typeof import("pg")>("pg");
    let peer: Socket | undefined;
    let querySeen!: () => void;
    const seen = new Promise<void>((resolve) => {
      querySeen = resolve;
    });
    const server = createServer((socket) => {
      peer = socket;
      socket.on("error", () => undefined);
      socket.once("data", () => {
        if (phase === "query") {
          // PostgreSQL AuthenticationOk + ReadyForQuery; deliberately never complete SQL.
          socket.write(
            Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]),
          );
          socket.once("data", querySeen);
        } else querySeen();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const client = new realPg.Client({
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      user: "fixture",
      database: "fixture",
      ssl: false,
      connectionTimeoutMillis: 500,
    });
    client.on("error", () => undefined);
    try {
      const connecting = client.connect();
      const work =
        phase === "query"
          ? connecting.then(() => client.query("SELECT 1"))
          : connecting;
      const failure = work.catch((error) => error);
      await seen;
      const closed = once(peer!, "close");
      await client.end();
      await closed;
      expect(peer!.destroyed).toBe(true);
      // pg intentionally leaves connect() pending after an intentional end();
      // the source's deadline race, not that promise, owns settlement.
      if (phase === "query") expect(await failure).toBeInstanceOf(Error);
    } finally {
      peer?.destroy();
      await client.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  2000,
);
it("rejects already-aborted work without source access", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(
    (
      await exportWork.run(
        { deadline: Date.now() + 100, signal: controller.signal },
        load,
      )
    ).status,
  ).toBe("unavailable");
  expect(db.credentials).not.toHaveBeenCalled();
});
it.each(["resolve", "reject"])(
  "bounds credentials and ignores their late %s without creating a client",
  async (outcome) => {
    let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
    db.credentials.mockImplementation(
      () =>
        new Promise((ok, fail) => {
          resolve = ok;
          reject = fail;
        }),
    );
    const promise = exportWork.run(
      { deadline: Date.now() + 100, signal: new AbortController().signal },
      load,
    );
    await vi.advanceTimersByTimeAsync(100);
    expect((await promise).status).toBe("unavailable");
    expect(db.credentials.mock.calls[0][0].aborted).toBe(true);
    if (outcome === "resolve") resolve(credentials);
    else reject(new Error("late credentials"));
    await vi.advanceTimersByTimeAsync(0);
    expect(db.clients).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);
it.each(["connect", "query"] as const)(
  "starts end synchronously on abort during %s even if end never settles",
  async (phase) => {
    const controller = new AbortController();
    db[phase].mockImplementation(() => new Promise(() => {}));
    db.end.mockImplementation(() => new Promise(() => {}));
    const promise = exportWork.run(
      { deadline: Date.now() + 1000, signal: controller.signal },
      load,
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(db.end).toHaveBeenCalledTimes(1);
    expect((await promise).status).toBe("unavailable");
    expect(() =>
      db.clients[0].emit("error", new Error("late error")),
    ).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  },
);
// A list's read budget is 20 s (drill.ts LIST_READ_MS; owner report 2026-12-07), was 12 s.
it("bounds ordinary credentials, connect and query by one 20000ms budget", async () => {
  db.credentials.mockImplementation(
    () =>
      new Promise((resolve) => setTimeout(() => resolve(credentials), 1000)),
  );
  db.connect.mockImplementation(
    () => new Promise((resolve) => setTimeout(resolve, 2000)),
  );
  db.query.mockImplementation(() => new Promise(() => {}));
  const promise = load();
  await vi.advanceTimersByTimeAsync(3000);
  expect(db.configs[0]).toMatchObject({
    connectionTimeoutMillis: 8000,
    query_timeout: 19000,
    statement_timeout: 19000,
  });
  expect(db.query).toHaveBeenCalledWith({
    text: expect.any(String),
    values: expect.any(Array),
    query_timeout: 17000,
  });
  await vi.advanceTimersByTimeAsync(16999);
  expect(db.end).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect((await promise).status).toBe("unavailable");
  expect(db.end).toHaveBeenCalledTimes(1);
});
it("uses the remaining export budget and awaits successful cleanup", async () => {
  let finish!: () => void;
  db.credentials.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(credentials), 30)),
  );
  db.connect.mockImplementation(
    () => new Promise((resolve) => setTimeout(resolve, 20)),
  );
  db.end.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  let settled = false;
  const promise = exportWork
    .run(
      { deadline: Date.now() + 100, signal: new AbortController().signal },
      () => drillSource("fixture sql", [42]),
    )
    .then((rows) => {
      settled = true;
      return rows;
    });
  await vi.advanceTimersByTimeAsync(50);
  expect(db.configs[0]).toMatchObject({
    connectionTimeoutMillis: 70,
    query_timeout: 70,
    statement_timeout: 70,
  });
  expect(db.query).toHaveBeenCalledWith({
    text: "fixture sql",
    values: [42],
    query_timeout: 50,
  });
  expect(settled).toBe(false);
  finish();
  expect(await promise).toEqual([]);
  expect(db.end).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
it("handles a client error while pending and a synchronous error thrown by end", async () => {
  db.query.mockImplementation(() => new Promise(() => {}));
  db.end.mockImplementation(() => {
    db.clients[0].emit("error", new Error("end event"));
    throw new Error("end throw");
  });
  const promise = load();
  await vi.advanceTimersByTimeAsync(0);
  db.clients[0].emit("error", new Error("socket failed"));
  expect((await promise).status).toBe("unavailable");
  expect(db.end).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
it("installed pg end destroys an active query stream (no live connection)", async () => {
  const { default: realPg } = await vi.importActual<typeof import("pg")>("pg");
  const client = new realPg.Client();
  const connection = (
    client as unknown as {
      connection: EventEmitter & {
        _connecting: boolean;
        stream: { destroy: () => void };
      };
      activeQuery: object;
    }
  ).connection;
  connection._connecting = true;
  (client as unknown as { activeQuery: object }).activeQuery = {};
  const destroy = vi
    .spyOn(connection.stream, "destroy")
    .mockImplementation(() => undefined);
  const ending = client.end();
  expect(destroy).toHaveBeenCalledTimes(1);
  connection.emit("end");
  await ending;
  destroy.mockRestore();
});
it("does not start a query when a timed-out connect resolves late", async () => {
  let connect!: () => void;
  db.connect.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        connect = resolve;
      }),
  );
  const promise = exportWork.run(
    { deadline: Date.now() + 100, signal: new AbortController().signal },
    load,
  );
  await vi.advanceTimersByTimeAsync(100);
  expect((await promise).status).toBe("unavailable");
  connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(db.query).not.toHaveBeenCalled();
  expect(db.end).toHaveBeenCalledTimes(1);
});
it("aborts a pending credential wait without constructing a client", async () => {
  db.credentials.mockImplementation(() => new Promise(() => {}));
  const controller = new AbortController();
  const promise = exportWork.run(
    { deadline: Date.now() + 1000, signal: controller.signal },
    load,
  );
  controller.abort();
  expect((await promise).status).toBe("unavailable");
  expect(db.clients).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});
it("does not fetch credentials or construct a client after the export deadline", async () => {
  const result = await exportWork.run(
    { deadline: Date.now(), signal: new AbortController().signal },
    load,
  );
  expect(result.status).toBe("unavailable");
  expect(db.credentials).not.toHaveBeenCalled();
  expect(db.clients).toHaveLength(0);
});
it.each(["connect", "query"] as const)(
  "ends a stalled %s at the deadline, absorbing late errors and end rejection",
  async (phase) => {
    let reject!: (error: Error) => void;
    db[phase].mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    db.end.mockRejectedValue(new Error("end failed"));
    const promise = exportWork.run(
      { deadline: Date.now() + 100, signal: new AbortController().signal },
      load,
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(db.end).toHaveBeenCalledTimes(1);
    expect((await promise).status).toBe("unavailable");
    expect(() =>
      db.clients[0].emit("error", new Error("late socket error")),
    ).not.toThrow();
    reject(new Error("late operation rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(db.query).toHaveBeenCalledTimes(phase === "connect" ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
