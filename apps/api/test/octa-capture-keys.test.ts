import { afterEach, expect, it, vi } from "vitest";
import {
  CAPTURE_KEYS_EXISTS_SQL,
  CAPTURE_KEYS_FRESH_MS,
  CAPTURE_KEYS_STAMP_SQL,
  CAPTURE_KEYS_TABLE,
  captureKeysCte,
  captureKeysProcedureSql,
  captureMatchJoin,
  swapCaptureKeys,
} from "../src/octa/data/capture-keys.js";
import {
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
  LIST_LEADS,
  LIST_LEADS_EXISTS_SQL,
  LIVE_LEADS,
  SUMMARY_LEADS,
  withLeadSource,
} from "../src/octa/data/lead-source.js";

afterEach(() => vi.restoreAllMocks());

const statement = `WITH scope AS (SELECT 'hitech' loc),${captureKeysCte("SELECT loc FROM scope", "$1::date", "$2::date")} SELECT COUNT(*) n FROM care.opvisit o JOIN scope s ON 1=1 ${captureMatchJoin("'hitech'", "s.loc")}`;
const recent = () => new Date(Date.now() - 60_000).toISOString();

it("carries both forms; inline builds the keys, stored reads the table", () => {
  const inline = swapCaptureKeys(statement, false);
  const stored = swapCaptureKeys(statement, true);
  expect(inline).toContain(`FROM ${LIVE_LEADS}`);
  expect(inline).not.toContain(CAPTURE_KEYS_TABLE);
  expect(inline).not.toContain("octa-ck:stored");
  expect(stored).toContain(
    `FROM ${CAPTURE_KEYS_TABLE} WHERE d BETWEEN $1::date AND $2::date`,
  );
  expect(stored).not.toContain(LIVE_LEADS);
  // Both forms are a CTE named cap_his, joined once per visit on the HIS doctor key.
  for (const sql of [inline, stored]) {
    expect(sql).toContain("cap_his AS (");
    expect(sql).toContain(
      "LEFT JOIN cap_his ck ON ck.loc=s.loc AND ck.du='hitech'",
    );
  }
  // MATCHED is a Redshift reserved word: no form names a column matched.
  expect(`${inline} ${stored}`).not.toMatch(/[\s,)]matched[\s,)]/i);
});

it("reads the stored keys while the table is fresh", async () => {
  const seen: string[] = [];
  const { query } = withLeadSource(async (sql) => {
    seen.push(sql);
    if (sql === CAPTURE_KEYS_EXISTS_SQL) return [{ present: 1 }];
    if (sql === CAPTURE_KEYS_STAMP_SQL) return [{ refreshed_at: recent() }];
    if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
    if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: recent() }];
    return [{ n: 1 }];
  });
  await query(statement, []);
  const ran = seen.at(-1)!;
  expect(ran).toContain(CAPTURE_KEYS_TABLE);
  expect(ran).not.toContain(SUMMARY_LEADS);
});

it("builds the keys from the summary when the stored table is stale or missing", async () => {
  for (const stamp of [
    [],
    [
      {
        refreshed_at: new Date(
          Date.now() - CAPTURE_KEYS_FRESH_MS - 60_000,
        ).toISOString(),
      },
    ],
  ]) {
    const seen: string[] = [];
    const { query } = withLeadSource(async (sql) => {
      seen.push(sql);
      if (sql === CAPTURE_KEYS_EXISTS_SQL)
        return stamp.length ? [{ present: 1 }] : [];
      if (sql === CAPTURE_KEYS_STAMP_SQL) return stamp;
      if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
      if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: recent() }];
      return [{ n: 1 }];
    });
    await query(statement, []);
    const ran = seen.at(-1)!;
    expect(ran).not.toContain(CAPTURE_KEYS_TABLE);
    expect(ran).toContain(`FROM ${SUMMARY_LEADS}`);
  }
});

it("falls back to inline keys when the stored table can't be read", async () => {
  const seen: string[] = [];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { query } = withLeadSource(async (sql) => {
    seen.push(sql);
    if (sql === CAPTURE_KEYS_EXISTS_SQL) return [{ present: 1 }];
    if (sql === CAPTURE_KEYS_STAMP_SQL) return [{ refreshed_at: recent() }];
    if (sql === LEAD_SOURCE_EXISTS_SQL) return [{ present: 1 }];
    if (sql === LEAD_SOURCE_SQL) return [{ refreshed_at: recent() }];
    if (sql.includes(CAPTURE_KEYS_TABLE)) throw new Error("permission denied");
    return [{ n: 2 }];
  });
  expect(await query(statement, [])).toEqual([{ n: 2 }]);
  expect(seen.at(-1)).not.toContain(CAPTURE_KEYS_TABLE);
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining("octa_capture_keys_fell_back_to_inline"),
  );
});

it("on the live view, builds the keys from the lists' copy instead", async () => {
  const seen: string[] = [];
  const { query } = withLeadSource(async (sql) => {
    seen.push(sql);
    if (sql === LIST_LEADS_EXISTS_SQL) return [{ present: 1 }];
    return [];
  });
  await query(statement, []);
  const ran = seen.at(-1)!;
  expect(ran).toContain(`FROM ${LIST_LEADS} x`);
  expect(ran).not.toContain(`FROM ${LIVE_LEADS} x`);
});

it("writes a procedure that builds the keys once from the leads summary", () => {
  const sql = captureKeysProcedureSql();
  expect(sql).toContain(
    "CREATE OR REPLACE PROCEDURE care.refresh_octa_capture_keys()",
  );
  expect(sql).toContain("FROM care.captured_leads_summary x");
  expect(sql).toContain("rank_in_concat=1");
  expect(sql).toContain(
    "ALTER TABLE care.octa_capture_keys_next RENAME TO octa_capture_keys",
  );
  expect(sql).not.toContain("octa-ck");
});

// Owner request 2026-12-05: a capture keys on its doctor, never on how care.doc spells the department
// (Malakpet's octa_dep held "ctvs", "gynaecology" while captures said the full names).
it("keys a capture on location, UHID, date and doctor, not the department", () => {
  const inline = swapCaptureKeys(
    captureKeysCte("'malakpet'", "'2026-12-01'", "'2026-12-05'"),
    false,
  );
  expect(inline).not.toMatch(/=ck\.dep|x\.department/);
  expect(captureKeysProcedureSql()).not.toMatch(/=ck\.dep|x\.department/);
});
