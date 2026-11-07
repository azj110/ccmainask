/* Stands in for apps/api/dist/redshift-source.js (see server.mjs). Every statement the app emits runs
   on a synthetic SQLite care schema; there is no connection and no credential read. */
export function withRedshift(run) {
  return run(globalThis.__honestQuery);
}
