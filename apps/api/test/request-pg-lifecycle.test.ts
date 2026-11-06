import pg from "pg";
import { createServer, type Socket, type AddressInfo } from "node:net";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { withRequestWork } from "@aster/runtime";
import { withRedshift } from "../src/redshift-source.js";
afterEach(() => vi.restoreAllMocks());
const frame = (type: string, body: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([Buffer.from(type), length, body]);
};
const ready = frame("Z", Buffer.from("I"));
const zeroRow = () => {
  const fields = Buffer.alloc(18);
  fields.writeInt32BE(23, 6);
  fields.writeInt16BE(4, 10);
  fields.writeInt32BE(-1, 12);
  return Buffer.concat([
    frame(
      "T",
      Buffer.concat([Buffer.from([0, 1]), Buffer.from("value\0"), fields]),
    ),
    frame("D", Buffer.from([0, 1, 0, 0, 0, 1, 48])),
    frame("C", Buffer.from("SELECT 1\0")),
    ready,
  ]);
};
it.each([
  "query-stall",
  "query-error",
  "disconnect",
  "cleanup-stall",
  "zero-success",
])(
  "shared source physically closes %s and recovers on the next connection",
  async (phase) => {
    const peers = new Set<Socket>();
    let queries = 0;
    let closes = 0;
    let mode = phase;
    const server = createServer((socket) => {
      peers.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        peers.delete(socket);
        closes++;
      });
      socket.once("data", () => {
        socket.write(Buffer.concat([frame("R", Buffer.alloc(4)), ready]));
        socket.on("data", (packet) => {
          if (packet[0] !== 81) return; // simple-query protocol, only synthetic SELECTs
          queries++;
          if (mode === "query-stall") return;
          if (mode === "disconnect") {
            socket.destroy();
            return;
          }
          if (mode === "query-error")
            socket.write(
              Buffer.concat([
                frame("E", Buffer.from("SERROR\0CXX000\0Mfixture failure\0\0")),
                ready,
              ]),
            );
          else socket.write(zeroRow());
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const original = pg.Client.prototype.connect;
    const clients: { connection: { stream: Socket } }[] = [];
    vi.spyOn(pg.Client.prototype, "connect").mockImplementation(function (
      this: pg.Client,
    ) {
      // Test transport adapter only: the product still requests verified TLS. The
      // separate SSL-stall tests execute it unchanged; this fixture speaks plain pg.
      const client = this as unknown as {
        ssl: unknown;
        connection: { ssl: unknown; stream: Socket };
      };
      expect(client.ssl).toEqual({ rejectUnauthorized: true });
      client.ssl = false;
      client.connection.ssl = false;
      clients.push(client);
      return original.call(this);
    } as never);
    const end = vi.spyOn(pg.Client.prototype, "end");
    if (phase === "cleanup-stall")
      end.mockImplementationOnce(() => new Promise(() => {}) as never);
    const auth = async () => ({
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      dbname: "fixture",
      user: "fixture",
      password: "fixture",
    });
    const run = () =>
      withRedshift((query) => query("SELECT 0 AS value", []), auth);
    try {
      const D = Date.now() + 500;
      const first = withRequestWork(D - 100, run);
      if (phase === "zero-success") expect(await first).toEqual([{ value: 0 }]);
      else await expect(first).rejects.toThrow();
      expect(Date.now()).toBeLessThan(D);
      expect(clients[0].connection.stream.destroyed).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peers.size).toBe(0);
      expect(closes).toBe(1);
      mode = "zero-success";
      expect(await withRequestWork(Date.now() + 500, run)).toEqual([
        { value: 0 },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peers.size).toBe(0);
      expect(queries).toBe(2);
      expect(closes).toBe(2);
      expect(end).toHaveBeenCalledTimes(2);
    } finally {
      for (const peer of peers) peer.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  3000,
);

it("with a reserve, a statement that outlives the budget rejects alone and the run returns", async () => {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () =>
      socket.write(Buffer.concat([frame("R", Buffer.alloc(4)), ready])),
    ); // Never answers a query.
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const original = pg.Client.prototype.connect;
  const clients: { connection: { stream: Socket } }[] = [];
  vi.spyOn(pg.Client.prototype, "connect").mockImplementation(function (
    this: pg.Client,
  ) {
    const client = this as unknown as {
      ssl: unknown;
      connection: { ssl: unknown; stream: Socket };
    };
    client.ssl = false;
    client.connection.ssl = false;
    clients.push(client);
    return original.call(this);
  } as never);
  const auth = async () => ({
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    dbname: "fixture",
    user: "fixture",
    password: "fixture",
  });
  try {
    const seen: string[] = [];
    const outcome = await withRequestWork(Date.now() + 500, () =>
      withRedshift(
        async (query) => {
          for (const sql of ["SELECT 1", "SELECT 2"])
            await query(sql, []).catch((error: Error) =>
              seen.push(error.message),
            );
          return "partial";
        },
        auth,
        { reserveMs: 200 },
      ),
    );
    expect(outcome).toBe("partial");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe("Metric budget exhausted");
    expect(clients[0].connection.stream.destroyed).toBe(true);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      (
        server as unknown as { closeAllConnections?: () => void }
      ).closeAllConnections?.();
      setTimeout(resolve, 50);
    });
  }
}, 3000);
