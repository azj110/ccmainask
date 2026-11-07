import pg from "pg";
import {
  checkRequest,
  requestWait,
  withRequestWork,
  requestWork,
} from "@aster/runtime";
import { loadRedshiftCredentials } from "./redshift.js";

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
  options: { reserveMs?: number; budgetMs?: number; statementMs?: number } = {},
): Promise<T> {
  const controller = new AbortController();
  return withRequestWork(
    Date.now() + (options.budgetMs ?? 12000),
    async () => {
      const auth = await requestWait(() =>
        load(requestWork.getStore()!.signal),
      );
      const budget = checkRequest();
      const client = new pg.Client({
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
      const fail = () => {
        if (!abandoned) controller.abort();
      };
      client.on?.("error", fail);
      signal.addEventListener("abort", destroy, { once: true });
      const reserve = options.reserveMs ?? 0;
      try {
        await requestWait(() => client.connect());
        return await run(async (text, values) => {
          const left = Math.min(
            checkRequest() - reserve,
            options.statementMs ?? Infinity,
          );
          const started = Date.now();
          if (abandoned || left <= 0)
            throw new Error("Metric budget exhausted");
          const query = { text, values, query_timeout: left };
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
      } catch (error) {
        destroy();
        throw error;
      } finally {
        try {
          if (!abandoned) await requestWait(close);
        } finally {
          destroy();
          signal.removeEventListener("abort", destroy);
          client.on?.("error", ignoreClientError);
          client.removeListener?.("error", fail);
        }
      }
    },
    controller.signal,
  );
}
function ignoreClientError() {}
