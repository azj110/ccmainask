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
): Promise<T> {
  const controller = new AbortController();
  return withRequestWork(
    Date.now() + 12000,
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
      const fail = () => controller.abort();
      client.on?.("error", fail);
      signal.addEventListener("abort", destroy, { once: true });
      try {
        await requestWait(() => client.connect());
        return await run(async (text, values) => {
          const query = { text, values, query_timeout: checkRequest() };
          return (await requestWait(() => client.query(query))).rows;
        });
      } catch (error) {
        destroy();
        throw error;
      } finally {
        try {
          await requestWait(close);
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
