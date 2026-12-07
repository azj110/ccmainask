import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientPool, withRedshift } from "../src/redshift-source.js";

const db = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
  clients: [] as (EventEmitter & {
    connection: { stream: { destroyed: boolean; destroy(): void } };
  })[],
}));
vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      connection = {
        stream: {
          destroyed: false,
          destroy: function (this: { destroyed: boolean }) {
            this.destroyed = true;
          },
        },
      };
      constructor() {
        super();
        db.clients.push(this as never);
      }
      connect = db.connect;
      query = db.query;
      end = db.end;
    },
  },
}));
const credentials = {
  host: "fixture",
  port: 5439,
  dbname: "fixture",
  user: "fixture",
  password: "fixture",
};
const load = async () => credentials;
beforeEach(() => {
  db.clients.length = 0;
  db.connect.mockReset().mockResolvedValue(undefined);
  db.query.mockReset().mockResolvedValue({ rows: [{ ok: 1 }] });
  db.end.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("a pooled connection", () => {
  it("is connected once and reused by the next clean run", async () => {
    const pool = clientPool();
    const run = () =>
      withRedshift(async (query) => (await query("SELECT 1", []))[0], load, {
        pool,
      });
    expect(await run()).toEqual({ ok: 1 });
    expect(await run()).toEqual({ ok: 1 });
    expect(db.clients).toHaveLength(1);
    expect(db.connect).toHaveBeenCalledTimes(1);
    expect(db.end).not.toHaveBeenCalled();
  });
  it("is not kept after a failed statement: the next run connects afresh", async () => {
    const pool = clientPool();
    db.query.mockRejectedValueOnce(new Error("Query read timeout"));
    await expect(
      withRedshift(async (query) => query("SELECT 1", []), load, { pool }),
    ).rejects.toThrow();
    expect(db.clients[0]!.connection.stream.destroyed).toBe(true);
    await withRedshift(async (query) => query("SELECT 1", []), load, { pool });
    expect(db.clients).toHaveLength(2);
    expect(db.connect).toHaveBeenCalledTimes(2);
  });
  it("is dropped when the socket died while parked, or when the login changed", async () => {
    const pool = clientPool();
    await withRedshift(async (query) => query("SELECT 1", []), load, { pool });
    db.clients[0]!.connection.stream.destroyed = true;
    await withRedshift(async (query) => query("SELECT 1", []), load, { pool });
    expect(db.clients).toHaveLength(2);
    await withRedshift(
      async (query) => query("SELECT 1", []),
      async () => ({ ...credentials, user: "other" }),
      { pool },
    );
    expect(db.clients).toHaveLength(3);
    expect(db.end).toHaveBeenCalled();
  });
  it("true means the module's shared pool", async () => {
    await withRedshift(async (query) => query("SELECT 1", []), load, {
      pool: true,
    });
    await withRedshift(async (query) => query("SELECT 1", []), load, {
      pool: true,
    });
    expect(db.clients).toHaveLength(1);
  });
  it("without a pool every run still connects and ends its own client", async () => {
    await withRedshift(async (query) => query("SELECT 1", []), load);
    await withRedshift(async (query) => query("SELECT 1", []), load);
    expect(db.clients).toHaveLength(2);
    expect(db.end).toHaveBeenCalledTimes(2);
  });
});

describe("every statement sent", () => {
  it("leaves dialysis-source admissions out of the admission table (owner 2026-12-05)", async () => {
    await withRedshift(
      (query) => query("SELECT COUNT(*) FROM care.admission_report a", []),
      load,
    );
    const sent = db.query.mock.calls[0]![0] as { text: string };
    expect(sent.text).toMatch(
      /FROM \(SELECT \* FROM \(SELECT \* FROM care\.admission_report d1a WHERE d1a\.admissiondate::date<'\d{4}-\d\d-\d\d'\) ndx WHERE COALESCE\(UPPER\(TRIM\(admission_from\)\),''\)<>'DIALYSIS'\) a$/,
    );
  });
});
