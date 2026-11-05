import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { createRedshiftSummarySource } from "../src/redshift.js";

const credentials = {
  host: "example.invalid",
  port: 5439,
  dbname: "prod",
  user: "arete",
  password: "secret",
};
const row = {
  opd_billed: "10127",
  admissions: "1408",
  advised: "1110",
  admitted_from_advised: "830",
};

describe("redshift summary source", () => {
  it.each([null, "", " ", false])(
    "rejects missing count %j rather than coercing to zero",
    async (value) => {
      const source = createRedshiftSummarySource({
        loadCredentials: async () => credentials,
        query: async () => ({ ...row, admissions: value }),
      });
      await expect(
        source({ from: "2026-03-01", to: "2026-03-31" }),
      ).rejects.toThrow(/missing admissions/);
    },
  );

  it("requires certificate verification on the actual pg client", async () => {
    const connect = vi
      .spyOn(pg.Client.prototype, "connect")
      .mockImplementation(function (this: pg.Client) {
        expect(this.ssl).toEqual({ rejectUnauthorized: true });
        return Promise.reject(new Error("certificate rejected"));
      });
    try {
      const source = createRedshiftSummarySource({
        loadCredentials: async () => credentials,
      });
      await expect(
        source({ from: "2026-03-01", to: "2026-03-31" }),
      ).rejects.toThrow("certificate rejected");
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      connect.mockRestore();
    }
  });

  it("returns numeric metrics and caches credentials across calls", async () => {
    let loads = 0;
    const source = createRedshiftSummarySource({
      loadCredentials: async () => {
        loads += 1;
        return credentials;
      },
      query: async (passed, from, to) => {
        expect(passed).toEqual(credentials);
        expect([from, to]).toEqual(["2026-03-01", "2026-03-31"]);
        return row;
      },
    });
    const range = { from: "2026-03-01", to: "2026-03-31" };
    expect(await source(range)).toEqual({
      opdBilled: 10127,
      admissions: 1408,
      advised: 1110,
      admittedFromAdvised: 830,
    });
    await source(range);
    expect(loads).toBe(1);
  });

  it("rejects on query failure, missing columns, and timeout", async () => {
    const range = { from: "2026-03-01", to: "2026-03-31" };
    const failing = createRedshiftSummarySource({
      loadCredentials: async () => credentials,
      query: async () => {
        throw new Error("connection refused");
      },
    });
    await expect(failing(range)).rejects.toThrow("connection refused");
    const partial = createRedshiftSummarySource({
      loadCredentials: async () => credentials,
      query: async () => ({ opd_billed: "1" }),
    });
    await expect(partial(range)).rejects.toThrow(/missing admissions/);
    const hanging = createRedshiftSummarySource({
      loadCredentials: async () => credentials,
      query: () => new Promise(() => undefined),
      timeoutMs: 20,
    });
    await expect(hanging(range)).rejects.toThrow(/timeout/);
  });

  it("retries credential loading after a failed load", async () => {
    let loads = 0;
    const source = createRedshiftSummarySource({
      loadCredentials: async () => {
        loads += 1;
        if (loads === 1) throw new Error("ssm unavailable");
        return credentials;
      },
      query: async () => row,
    });
    const range = { from: "2026-03-01", to: "2026-03-31" };
    await expect(source(range)).rejects.toThrow("ssm unavailable");
    expect((await source(range)).opdBilled).toBe(10127);
  });
});
