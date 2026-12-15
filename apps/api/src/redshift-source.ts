import pg from "pg";
import {
  checkRequest,
  requestWait,
  withRequestWork,
  requestWork,
} from "@aster/runtime";
import {
  loadRedshiftCredentials,
  type RedshiftCredentials,
} from "./redshift.js";
import { withoutDialysis } from "./octa/data/no-dialysis.js";
import { upToYesterday } from "./octa/data/d1.js";

/**
 * A caller-owned place to keep one clean connection between runs, for a job that opens hundreds in a
 * row (the warmer: one per task, about 0.7 s each on the live cluster). Requests never pass one, so
 * each request still gets its own connection and tears it down as before.
 */
export type ClientPool = {
  take(auth: RedshiftCredentials): pg.Client | undefined;
  park(auth: RedshiftCredentials, client: pg.Client): void;
};
const alive = (client: pg.Client) =>
  (client as unknown as { connection?: { stream?: { destroyed?: boolean } } })
    .connection?.stream?.destroyed === false;
/** Holds at most one client, dropped after maxIdleMs or on any error while parked. */
export function clientPool(maxIdleMs = 120_000): ClientPool {
  let idle: { client: pg.Client; key: string; at: number } | undefined;
  const keyOf = (a: RedshiftCredentials) =>
    JSON.stringify([a.host, a.port, a.dbname, a.user]);
  const drop = () => {
    const held = idle;
    idle = undefined;
    if (held) void Promise.resolve(held.client.end()).catch(() => undefined);
  };
  return {
    take(auth) {
      const held = idle;
      if (!held) return undefined;
      idle = undefined;
      held.client.removeListener("error", drop);
      if (
        held.key !== keyOf(auth) ||
        Date.now() - held.at > maxIdleMs ||
        !alive(held.client)
      ) {
        void Promise.resolve(held.client.end()).catch(() => undefined);
        return undefined;
      }
      return held.client;
    },
    park(auth, client) {
      drop();
      if (!alive(client)) return;
      idle = { client, key: keyOf(auth), at: Date.now() };
      client.once("error", drop);
    },
  };
}

/** One cancellable physical connection for metrics, drill, export and legacy summary. */
export function withRedshift<T>(
  run: (
    query: (
      sql: string,
      values: unknown[],
    ) => Promise<Record<string, unknown>[]>,
  ) => Promise<T>,
  load = loadRedshiftCredentials,
  /**
   * reserveMs keeps that much of the budget back: a statement that runs out rejects on its own,
   * and the run can still return what it has instead of the whole request failing at the deadline.
   */
  /** budgetMs and statementMs: off the request path, the warmer allows more than a request can. */
  /**
   * pool: reuse a parked connection and park this one after a clean run. Never on the request path.
   * true means this module's one shared pool, so a caller need not hold one.
   */
  options: {
    reserveMs?: number;
    budgetMs?: number;
    statementMs?: number;
    pool?: ClientPool | true;
  } = {},
): Promise<T> {
  const controller = new AbortController();
  return withRequestWork(
    Date.now() + (options.budgetMs ?? 12000),
    async () => {
      const auth = await requestWait(() =>
        load(requestWork.getStore()!.signal),
      );
      const budget = checkRequest();
      const pool =
        options.pool === true ? (shared ??= clientPool()) : options.pool;
      const reused = pool?.take(auth);
      const client =
        reused ??
        new pg.Client({
          host: auth.host,
          port: auth.port,
          database: auth.dbname,
          user: auth.user,
          password: auth.password,
          ssl: { rejectUnauthorized: true },
          connectionTimeoutMillis: Math.min(8000, budget),
          query_timeout: budget,
          statement_timeout: budget,
        });
      const signal = requestWork.getStore()!.signal;
      let ending: Promise<void> | undefined;
      const close = () => {
        if (!ending) {
          ending = Promise.resolve();
          try {
            ending = Promise.resolve(client.end());
          } catch (error) {
            ending = Promise.reject(error);
          }
          void ending.catch(() => undefined);
        }
        return ending;
      };
      const destroy = () => {
        // pg end() alone can wait on SSL negotiation. Destroy the actual transport,
        // including during connect, before settling cancellation. Pinned pg 8 seam.
        (
          client as unknown as { connection?: { stream?: { destroy(): void } } }
        ).connection?.stream?.destroy();
        void close();
      };
      // After a statement outlives its share, pg would queue the next one behind it on this
      // connection until the server cancels it. Drop the transport and refuse further statements.
      let abandoned = false;
      let failed = false;
      const fail = () => {
        failed = true;
        if (!abandoned) controller.abort();
      };
      client.on?.("error", fail);
      signal.addEventListener("abort", destroy, { once: true });
      const reserve = options.reserveMs ?? 0;
      // Parked only after a run with no error, no cancellation and no abandoned statement.
      let clean = false;
      try {
        if (!reused) await requestWait(() => client.connect());
        const value = await run(async (text, values) => {
          const left = Math.min(
            checkRequest() - reserve,
            options.statementMs ?? Infinity,
          );
          const started = Date.now();
          if (abandoned || left <= 0)
            throw new Error("Metric budget exhausted");
          // Dialysis-source admissions are out of every admission base (octa/data/no-dialysis.ts);
          // admissions and revenue count up to yesterday (octa/data/d1.ts, owner 2026-12-07).
          const query = {
            text: upToYesterday(withoutDialysis(text)),
            values,
            query_timeout: left,
          };
          try {
            return (await requestWait(() => client.query(query))).rows;
          } catch (error) {
            if (reserve && Date.now() - started >= left) {
              abandoned = true;
              destroy();
            }
            throw error;
          }
        });
        clean = !abandoned && !failed && !signal.aborted;
        return value;
      } catch (error) {
        destroy();
        throw error;
      } finally {
        try {
          if (clean && pool) {
            signal.removeEventListener("abort", destroy);
            client.removeListener?.("error", fail);
            pool.park(auth, client);
          } else if (!abandoned) await requestWait(close);
        } finally {
          if (!(clean && pool)) {
            destroy();
            signal.removeEventListener("abort", destroy);
            client.on?.("error", ignoreClientError);
            client.removeListener?.("error", fail);
          }
        }
      }
    },
    controller.signal,
  );
}
function ignoreClientError() {}
let shared: ClientPool | undefined;
