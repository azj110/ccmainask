/**
 * Unit scope for open SQL on cc_ai (lane am-scope, US-0.2). Enforced here in the server, never in the
 * prompt.
 *
 * Every place the query reads a table (after FROM, JOIN, or a comma in a FROM list, at any depth:
 * CTEs, subqueries, UNION branches, parenthesised joins) is replaced by a derived table that holds
 * only the caller's units:
 *
 *   FROM advice a   ->   FROM (SELECT * FROM cc_ai.advice WHERE unit_key IN ('banjara')) a
 *
 * There is then no unfiltered row anywhere in the query, so nothing the SQL says around it can
 * reach another unit. Everything this cannot prove safe is refused (fails closed): a table not on
 * the list, another schema, a known table name the rewriter did not wrap, comments, backslashes,
 * dollar quotes, unicode escapes, `TABLE x`, table functions, a CTE named like a table, unbalanced
 * brackets or quotes.
 */

export class SqlScopeRefused extends Error {}

/** cc_ai tables and views with a unit_key column: filtered on it. */
export const SCOPED_TABLES = new Set([
  "unit_map",
  "opd_visit",
  "admission",
  "advice",
  "billing",
  "emr_advice",
  "emr_note",
  "octa_ticket",
  "octa_staff_day",
  "doctor_month",
  "specialty_month",
  "slm_month",
  "prescription_read",
  "prescription_service",
  "procedure_billed",
  "lead_procedure",
  "patient_journey",
  "lead_followup",
  "lead_notes",
  "v_opd_visit",
  "v_admission",
  "v_advice",
  "feed_status", // am-feedgate: counts per unit, day and feed (integrator)
]);
/** OCTA events and calls carry no unit: they follow their ticket's unit (blank-unit tickets: no one). */
export const TICKET_TABLES = new Set(["octa_activity", "octa_call"]);
/** Reference tables with no patient and no unit rows: read as written. */
export const REFERENCE_TABLES = new Set([
  "company_type",
  "refresh_log",
  "data_status",
]);
const KNOWN = new Set([
  ...SCOPED_TABLES,
  ...TICKET_TABLES,
  ...REFERENCE_TABLES,
]);
const SCHEMAS = new Set(["cc_ai", "cc_ai_m"]);

/** Words that end a FROM list at their own depth. */
const END_FROM = new Set([
  "where",
  "group",
  "having",
  "order",
  "limit",
  "offset",
  "qualify",
  "window",
  "fetch",
]);
const SET_OPS = new Set(["union", "intersect", "except", "minus"]);
/** Words that can follow a table and are not an alias. */
const NOT_ALIAS = new Set([
  ...END_FROM,
  ...SET_OPS,
  "on",
  "using",
  "join",
  "inner",
  "left",
  "right",
  "full",
  "outer",
  "cross",
  "natural",
  "as",
  "select",
  "from",
  "with",
]);

type Token = {
  kind: "word" | "quoted" | "string" | "number" | "punct";
  text: string;
  /** Lower-cased identifier name for word and quoted tokens. */
  name: string;
  start: number;
  end: number;
};

function tokenize(sql: string): Token[] {
  if (/\\/.test(sql))
    throw new SqlScopeRefused("Backslashes are not allowed in SQL here.");
  if (/--|\/\*/.test(sql))
    throw new SqlScopeRefused("Comments are not allowed in SQL here.");
  if (/\bu&\s*['"]/i.test(sql))
    throw new SqlScopeRefused("Unicode escapes are not allowed in SQL here.");
  const out: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === "'" || c === '"') {
      i++;
      for (;;) {
        if (i >= sql.length)
          throw new SqlScopeRefused("Unterminated quote in the SQL.");
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      const text = sql.slice(start, i);
      const inner = text.slice(1, -1).replace(c === '"' ? /""/g : /''/g, c);
      out.push(
        c === "'"
          ? { kind: "string", text, name: "", start, end: i }
          : {
              kind: "quoted",
              text,
              name: inner.toLowerCase(),
              start,
              end: i,
            },
      );
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i]!)) i++;
      const text = sql.slice(start, i);
      out.push({ kind: "word", text, name: text.toLowerCase(), start, end: i });
      continue;
    }
    if (/[0-9]/.test(c)) {
      while (i < sql.length && /[0-9.eE]/.test(sql[i]!)) i++;
      out.push({
        kind: "number",
        text: sql.slice(start, i),
        name: "",
        start,
        end: i,
      });
      continue;
    }
    if (c === "$")
      throw new SqlScopeRefused("Dollar quoting is not allowed in SQL here.");
    if (c.charCodeAt(0) > 127)
      throw new SqlScopeRefused(
        "Only plain ASCII names are allowed outside quotes.",
      );
    i++;
    out.push({ kind: "punct", text: c, name: "", start, end: i });
  }
  return out;
}

type Frame = {
  sawSelect: boolean;
  inFrom: boolean;
  expectTable: boolean;
  /** Inside the WITH list of this level, before its main SELECT. */
  inWith: boolean;
  expectCte: boolean;
  ctes: Set<string>;
};
const frame = (expectTable = false): Frame => ({
  sawSelect: false,
  inFrom: expectTable,
  expectTable,
  inWith: false,
  expectCte: false,
  ctes: new Set(),
});

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

function wrapper(table: string, units: readonly string[]): string {
  const list = units.map(lit).join(",");
  if (TICKET_TABLES.has(table))
    return `(SELECT * FROM cc_ai.${table} WHERE ticket_id IN (SELECT ticket_id FROM cc_ai.octa_ticket WHERE unit_key IN (${list})))`;
  return `(SELECT * FROM cc_ai.${table} WHERE unit_key IN (${list}))`;
}

/**
 * Returns the SQL with every cc_ai table limited to `units`. "all" = the caller holds every unit:
 * the table checks still apply but no filter is added. An empty list is refused.
 */
export function scopeCcAiSql(
  sql: string,
  units: readonly string[] | "all",
): string {
  if (units !== "all" && !units.length)
    throw new SqlScopeRefused(
      "You have no units, so there is no data to read.",
    );
  const tokens = tokenize(sql);
  const isIdent = (t: Token | undefined) =>
    !!t && (t.kind === "word" || t.kind === "quoted");
  const stack: Frame[] = [frame()];
  const top = () => stack[stack.length - 1]!;
  const cteVisible = (name: string) => stack.some((f) => f.ctes.has(name));
  /** Token ranges to replace: [first, last] -> text. */
  const edits: { from: number; to: number; text: string }[] = [];
  const wrapped = new Set<number>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const f = top();
    if (t.kind === "punct") {
      if (t.text === ";") throw new SqlScopeRefused("One statement only.");
      if (t.text === "(") {
        const child = frame(f.expectTable);
        f.expectTable = false;
        f.expectCte = false;
        stack.push(child);
        continue;
      }
      if (t.text === ")") {
        stack.pop();
        if (!stack.length)
          throw new SqlScopeRefused("Unbalanced brackets in the SQL.");
        continue;
      }
      if (t.text === ",") {
        if (f.inFrom) f.expectTable = true;
        else if (f.inWith) f.expectCte = true;
        continue;
      }
      continue;
    }
    if (t.kind === "word") {
      const w = t.name;
      if (w === "table")
        throw new SqlScopeRefused("TABLE is not allowed; use SELECT * FROM.");
      if (w === "with") {
        f.expectTable = false;
        f.inWith = true;
        f.expectCte = true;
        continue;
      }
      if (w === "recursive" && f.expectCte) continue;
      if (w === "select") {
        f.sawSelect = true;
        f.inFrom = false;
        f.expectTable = false;
        f.inWith = false;
        f.expectCte = false;
        continue;
      }
      if (w === "from" && f.sawSelect) {
        f.inFrom = true;
        f.expectTable = true;
        continue;
      }
      if (w === "join" && (f.sawSelect || f.inFrom)) {
        f.inFrom = true;
        f.expectTable = true;
        continue;
      }
      if (END_FROM.has(w)) {
        f.inFrom = false;
        f.expectTable = false;
        continue;
      }
      if (SET_OPS.has(w)) {
        f.inFrom = false;
        f.expectTable = false;
        f.sawSelect = false;
        continue;
      }
      if (w === "on" || w === "using") {
        f.expectTable = false;
        continue;
      }
    }
    if (f.expectCte && isIdent(t)) {
      if (KNOWN.has(t.name))
        throw new SqlScopeRefused(
          `A WITH name may not reuse the table name "${t.name}".`,
        );
      f.ctes.add(t.name);
      f.expectCte = false;
      continue;
    }
    if (f.expectTable && isIdent(t)) {
      // A dotted chain: name, schema.name or db.schema.name.
      const parts = [t];
      let j = i;
      while (tokens[j + 1]?.text === "." && isIdent(tokens[j + 2])) {
        parts.push(tokens[j + 2]!);
        j += 2;
      }
      f.expectTable = false;
      if (parts.length > 2)
        throw new SqlScopeRefused("Only cc_ai tables can be read.");
      if (parts.length === 2 && !SCHEMAS.has(parts[0]!.name))
        throw new SqlScopeRefused(
          `Only the cc_ai views can be read (not "${parts[0]!.name}").`,
        );
      const name = parts[parts.length - 1]!.name;
      if (tokens[j + 1]?.text === "(")
        throw new SqlScopeRefused("Table functions are not allowed here.");
      if (parts.length === 1 && cteVisible(name)) {
        i = j;
        continue;
      }
      if (!KNOWN.has(name))
        throw new SqlScopeRefused(
          `Unknown table "${name}". Only the cc_ai views can be read (see get_context topic data).`,
        );
      for (let k = i; k <= j; k++) wrapped.add(k);
      const next = tokens[j + 1];
      const aliased =
        !!next &&
        (next.kind === "quoted" ||
          (next.kind === "word" && !NOT_ALIAS.has(next.name)) ||
          (next.kind === "word" && next.name === "as"));
      if (units !== "all" && !REFERENCE_TABLES.has(name))
        edits.push({
          from: i,
          to: j,
          text: `${wrapper(name, units)}${aliased ? "" : ` AS ${name}`}`,
        });
      i = j;
      continue;
    }
    // Anything else where a table was expected (ONLY, LATERAL, a literal): stop expecting one. A
    // table name that follows is then caught by the leftover check below.
    if (f.expectTable) f.expectTable = false;
  }
  if (stack.length !== 1)
    throw new SqlScopeRefused("Unbalanced brackets in the SQL.");

  // Leftover check: a unit table's name anywhere it was not wrapped, other than as a
  // `table.column` qualifier, is a read the rewriter did not see. Refuse it.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (wrapped.has(i) || !isIdent(t)) continue;
    if (!SCOPED_TABLES.has(t.name) && !TICKET_TABLES.has(t.name)) continue;
    if (tokens[i + 1]?.text === ".") continue;
    throw new SqlScopeRefused(
      `"${t.name}" is used where it cannot be checked; read it with FROM ${t.name}.`,
    );
  }

  if (!edits.length) return sql;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += sql.slice(at, tokens[e.from]!.start) + e.text;
    at = tokens[e.to]!.end;
  }
  return out + sql.slice(at);
}
