import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsvLine, stringifyCsv } from "./csv.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const DEFAULT_SOURCE_PATH =
  "C:\\Users\\shubh\\AppData\\Local\\hermes\\attachments\\OCTA-Command-Center-Dashboard__v20.html";
export const SOURCE_PATH =
  process.env.ASTER_UI_EVIDENCE_PATH ?? DEFAULT_SOURCE_PATH;
export const EXPECTED_SOURCE_HASH =
  "5AC7E240E6ACCC0CC98BA41008A8DB79B55740376B5BFDB1E9E9E1DEF617ACA7";
// Artifact integrity digest for the committed portable ledger CSV.
export const EXPECTED_INTERACTION_LEDGER_SHA256 =
  "A3A724C7FD04007B6275C0418AA18F0F109047A0AE3920B3446277ACB4A21E52";
export const EXPECTED_INTERACTION_LEDGER_ROWS = 204;
export const INTERACTION_LEDGER_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "interaction_ledger.csv",
);

export const REQUIRED_INTERACTION_COLUMNS = [
  "interaction_id",
  "source_line",
  "evidence_kind",
  "category",
  "event_type",
  "control_type",
  "control_identity",
  "handler_identity",
  "expected_behavior",
  "disposition",
  "implementation_status",
];

const INLINE_EVENT_PATTERN =
  /\b(onclick|onchange|oninput|onfocus|onblur|onmouseover|onmouseenter|onmouseleave|onkeydown|onkeyup)\s*=\s*"([^"]*)"/g;
const INTERACTIVE_TAG_PATTERN =
  /<(button|input|select|textarea|a|span)\b[^>]*>/g;
const DOCUMENT_LISTENER_PATTERN =
  /\b(document|window)\.addEventListener\(\s*['"]([a-z]+)['"]\s*,\s*(.+)\)\s*;?/g;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const LONG_DIGIT_PATTERN = /\b\d{7,}\b/;
const STRUCTURAL_ATTRIBUTE_PATTERN =
  /\b(id|class|type|role|href|data-[a-z0-9_-]+|tabindex)=("([^"]*)"|'([^']*)')/gi;
const INTERACTIVE_LISTENER_EVENTS = new Set([
  "blur",
  "click",
  "focus",
  "keydown",
  "keyup",
  "mouseenter",
  "mouseleave",
  "mouseover",
]);
const MAX_SOURCE_LINE = 6074;
const PRODUCT_TRUTH_PORTABLE_MODE = "portable";
const ALLOWED_EVENT_TYPES = new Set([
  "blur",
  "click",
  "change",
  "focus",
  "input",
  "keydown",
  "keyup",
  "mouseenter",
  "mouseleave",
  "mouseover",
]);
const ALLOWED_CONTROL_TYPES = new Set([
  "anchor",
  "button",
  "element",
  "input",
  "listener",
  "select",
  "textarea",
]);

const EXPECTED_BEHAVIOR_BY_CATEGORY = {
  action: "launch_governed_action",
  back: "navigate_previous",
  clickable: "TBD",
  drill: "toggle_drill",
  export: "generate_governed_export",
  filter: "apply_filter",
  hover_focus: "show_help_or_status",
  keyboard: "keyboard_shortcut",
  modal: "open_or_close_modal",
  navigation: "navigate_scope",
  selectable: "update_selection",
  selection: "toggle_selection",
  settings: "preview_or_persist_settings",
  typable: "edit_input",
};
const ALLOWED_CATEGORIES = new Set(Object.keys(EXPECTED_BEHAVIOR_BY_CATEGORY));

function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex").toUpperCase();
}

function normalizeLedgerLineEndings(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function computeSourceHash(sourcePath = SOURCE_PATH) {
  return sha256Hex(readFileSync(sourcePath));
}

export function computeLedgerHash(ledgerPath = INTERACTION_LEDGER_PATH) {
  return sha256Hex(
    normalizeLedgerLineEndings(readFileSync(ledgerPath, "utf8")),
  );
}

function readSourceLines(sourcePath) {
  return readFileSync(sourcePath, "utf8").split(/\r?\n/);
}

function normalizeText(text) {
  return text
    .replace(/\$\{[^}]+\}/g, "template_expr")
    .replace(/'[^']*'/g, "quoted")
    .replace(/"[^"]*"/g, "quoted")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeToken(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

function structuralAttributes(tagMarkup) {
  const attrs = [];
  for (const match of tagMarkup.matchAll(STRUCTURAL_ATTRIBUTE_PATTERN)) {
    const attrName = match[1].toLowerCase();
    const attrValue = sanitizeToken(normalizeText(match[3] ?? match[4] ?? ""));
    if (!attrValue) {
      continue;
    }

    if (
      attrName === "href" &&
      !["#", "mailto", "javascript:void-0"].includes(attrValue)
    ) {
      attrs.push("href:masked");
      continue;
    }

    attrs.push(`${attrName}:${attrValue}`);
  }

  return attrs;
}

function firstIdentifier(text) {
  const functionMatch = text.match(/([A-Za-z_$][\w$]*)\s*\(/u);
  if (functionMatch) {
    return sanitizeToken(functionMatch[1]);
  }

  if (text.includes("window.location.href")) {
    return "window.location.href";
  }

  return "inline";
}

function tagSegmentForMatch(line, matchIndex) {
  const tagStart = line.lastIndexOf("<", matchIndex);
  const tagEnd = line.indexOf(">", matchIndex);
  return tagStart >= 0 && tagEnd >= tagStart
    ? line.slice(tagStart, tagEnd + 1)
    : "";
}

function controlTypeFromTag(tagName) {
  if (tagName === "button") {
    return "button";
  }
  if (tagName === "select") {
    return "select";
  }
  if (tagName === "textarea") {
    return "textarea";
  }
  if (tagName === "a") {
    return "anchor";
  }
  if (tagName === "input") {
    return "input";
  }
  return "element";
}

function categoryFromEvidence({
  line,
  eventType,
  controlType,
  controlIdentity,
  handlerIdentity,
}) {
  const signal =
    `${line} ${controlIdentity} ${handlerIdentity} ${eventType}`.toLowerCase();

  if (signal.includes("back")) {
    return "back";
  }
  if (eventType === "keydown" || eventType === "keyup") {
    return "keyboard";
  }
  if (
    signal.includes("download") ||
    signal.includes("export") ||
    signal.includes("pdf")
  ) {
    return "export";
  }
  if (
    signal.includes("mailto") ||
    signal.includes("email") ||
    signal.includes("send") ||
    signal.includes("take-action")
  ) {
    return "action";
  }
  if (
    signal.includes("setting") ||
    signal.includes("save") ||
    signal.includes("threshold") ||
    signal.includes("owner") ||
    signal.includes("exception") ||
    signal.includes("add-user") ||
    signal.includes("testexception")
  ) {
    return "settings";
  }
  if (signal.includes("modal") || signal.includes("dialog")) {
    return "modal";
  }
  if (
    signal.includes("drill") ||
    signal.includes("expand") ||
    signal.includes("toggle")
  ) {
    return controlType === "input" ? "selection" : "drill";
  }
  if (
    signal.includes("filter") ||
    signal.includes("date") ||
    signal.includes("period") ||
    signal.includes("payor") ||
    signal.includes("case") ||
    signal.includes("preset")
  ) {
    return "filter";
  }
  if (
    signal.includes("nav") ||
    signal.includes("page") ||
    signal.includes("report")
  ) {
    return "navigation";
  }
  if (
    eventType === "focus" ||
    eventType === "blur" ||
    eventType === "mouseover" ||
    eventType === "mouseenter" ||
    eventType === "mouseleave" ||
    signal.includes("data-tip")
  ) {
    return "hover_focus";
  }
  if (controlType === "select") {
    return "selectable";
  }
  if (controlType === "textarea") {
    return "typable";
  }
  if (controlType === "input") {
    if (signal.includes("checkbox")) {
      return "selection";
    }
    return "typable";
  }

  return "clickable";
}

function dispositionFromEvidence({ line, category, handlerIdentity }) {
  const signal = `${line} ${handlerIdentity}`.toLowerCase();
  if (
    category === "action" ||
    category === "export" ||
    (category === "settings" &&
      (signal.includes("save") ||
        signal.includes("add-user") ||
        signal.includes("testexception") ||
        signal.includes("applythresholds"))) ||
    signal.includes("mailto") ||
    signal.includes("window.location.href") ||
    signal.includes("in-production")
  ) {
    return "REPLACED-SECURELY";
  }

  return "PRESERVED";
}

function expectedBehaviorForCategory(category) {
  return EXPECTED_BEHAVIOR_BY_CATEGORY[category] ?? "TBD";
}

function makeInteractionId(lineNumber, identity) {
  const digest = createHash("sha1")
    .update(`${lineNumber}|${identity}`)
    .digest("hex")
    .slice(0, 10)
    .toUpperCase();
  return `INT-L${lineNumber}-${digest}`;
}

function buildRow({
  sourceLine,
  evidenceKind,
  category,
  eventType,
  controlType,
  controlIdentity,
  handlerIdentity,
}) {
  const idSeed = [
    sourceLine,
    evidenceKind,
    category,
    eventType,
    controlType,
    controlIdentity,
    handlerIdentity,
  ].join("|");

  return {
    interaction_id: makeInteractionId(sourceLine, idSeed),
    source_line: String(sourceLine),
    evidence_kind: evidenceKind,
    category,
    event_type: eventType,
    control_type: controlType,
    control_identity: controlIdentity,
    handler_identity: handlerIdentity,
    expected_behavior: expectedBehaviorForCategory(category),
    disposition: dispositionFromEvidence({
      line: controlIdentity,
      category,
      handlerIdentity,
    }),
    implementation_status: "TBD",
  };
}

function extractInlineHandlerRows(line, lineNumber) {
  const rows = [];

  for (const match of line.matchAll(INLINE_EVENT_PATTERN)) {
    const eventName = match[1].toLowerCase();
    const handlerSource = match[2];
    const tagMarkup = tagSegmentForMatch(line, match.index ?? 0);
    const tagName = (
      tagMarkup.match(/^<([a-z]+)/i)?.[1] ?? "element"
    ).toLowerCase();
    const controlIdentity = [
      `tag:${tagName}`,
      ...structuralAttributes(tagMarkup),
    ]
      .map((entry) => sanitizeToken(entry))
      .filter(Boolean)
      .join("|");
    const handlerIdentity = sanitizeToken(
      `${eventName}:${firstIdentifier(handlerSource)}${
        handlerSource.includes("mailto:") ? "|mailto" : ""
      }`,
    );
    const controlType = controlTypeFromTag(tagName);
    const category = categoryFromEvidence({
      line,
      eventType: eventName.replace(/^on/u, ""),
      controlType,
      controlIdentity,
      handlerIdentity,
    });

    rows.push(
      buildRow({
        sourceLine: lineNumber,
        evidenceKind: "inline_handler",
        category,
        eventType: eventName.replace(/^on/u, ""),
        controlType,
        controlIdentity,
        handlerIdentity,
      }),
    );
  }

  return rows;
}

function isStandaloneInteractiveTag(tagMarkup) {
  if (INLINE_EVENT_PATTERN.test(tagMarkup)) {
    INLINE_EVENT_PATTERN.lastIndex = 0;
    return false;
  }
  INLINE_EVENT_PATTERN.lastIndex = 0;

  const tagName = (tagMarkup.match(/^<([a-z]+)/i)?.[1] ?? "").toLowerCase();
  if (tagName === "a") {
    return /\b(href|id|class|role|tabindex)=/i.test(tagMarkup);
  }

  return (
    /\btabindex=/i.test(tagMarkup) ||
    /\bdata-tip=/i.test(tagMarkup) ||
    /^<(button|input|select|textarea|a)\b/i.test(tagMarkup)
  );
}

function extractInteractiveTagRows(line, lineNumber) {
  const rows = [];

  for (const match of line.matchAll(INTERACTIVE_TAG_PATTERN)) {
    const tagMarkup = match[0];
    if (!isStandaloneInteractiveTag(tagMarkup)) {
      continue;
    }

    const tagName = match[1].toLowerCase();
    const controlIdentity = [
      `tag:${tagName}`,
      ...structuralAttributes(tagMarkup),
    ]
      .map((entry) => sanitizeToken(entry))
      .filter(Boolean)
      .join("|");
    const controlType = controlTypeFromTag(tagName);
    const category = categoryFromEvidence({
      line,
      eventType:
        tagName === "select"
          ? "change"
          : tagName === "input"
            ? "input"
            : "click",
      controlType,
      controlIdentity,
      handlerIdentity: "none",
    });

    rows.push(
      buildRow({
        sourceLine: lineNumber,
        evidenceKind: "interactive_tag",
        category,
        eventType:
          category === "hover_focus"
            ? "focus"
            : tagName === "select"
              ? "change"
              : tagName === "input" || tagName === "textarea"
                ? "input"
                : "click",
        controlType,
        controlIdentity,
        handlerIdentity: "none",
      }),
    );
  }

  return rows;
}

function extractListenerRows(line, lineNumber) {
  const rows = [];

  for (const match of line.matchAll(DOCUMENT_LISTENER_PATTERN)) {
    const target = match[1].toLowerCase();
    const eventType = match[2].toLowerCase();
    if (!INTERACTIVE_LISTENER_EVENTS.has(eventType)) {
      continue;
    }

    const listenerBody = normalizeText(match[3]);
    const handlerIdentity = sanitizeToken(
      `${target}:${eventType}:${firstIdentifier(listenerBody)}${
        listenerBody.includes("escape") ? "|escape" : ""
      }`,
    );
    const category = categoryFromEvidence({
      line,
      eventType,
      controlType: "listener",
      controlIdentity: `listener:${target}`,
      handlerIdentity,
    });

    rows.push(
      buildRow({
        sourceLine: lineNumber,
        evidenceKind: "event_listener",
        category,
        eventType,
        controlType: "listener",
        controlIdentity: `listener:${target}`,
        handlerIdentity,
      }),
    );
  }

  return rows;
}

function compareRows(left, right) {
  const lineDelta = Number(left.source_line) - Number(right.source_line);
  if (lineDelta !== 0) {
    return lineDelta;
  }

  return left.interaction_id.localeCompare(right.interaction_id);
}

export function generateInteractionRows(sourcePath = SOURCE_PATH) {
  if (computeSourceHash(sourcePath) !== EXPECTED_SOURCE_HASH) {
    throw new Error(`Unexpected source hash for ${sourcePath}`);
  }

  const rows = [];
  const lines = readSourceLines(sourcePath);

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    rows.push(...extractInlineHandlerRows(line, lineNumber));
    rows.push(...extractInteractiveTagRows(line, lineNumber));
    rows.push(...extractListenerRows(line, lineNumber));
  }

  const deduped = [];
  const seen = new Set();
  for (const row of rows.sort(compareRows)) {
    const key = REQUIRED_INTERACTION_COLUMNS.map((column) => row[column]).join(
      "|",
    );
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(row);
  }

  return deduped;
}

export function interactionRowsToCsv(rows) {
  return stringifyCsv(rows, REQUIRED_INTERACTION_COLUMNS);
}

function readLedgerRows(ledgerPath) {
  const content = readFileSync(ledgerPath, "utf8").trim();
  const [headerLine, ...lines] = content.split(/\r?\n/);
  const headers = parseCsvLine(headerLine);
  return {
    headers,
    rows: lines.map((line) => {
      const cells = parseCsvLine(line);
      return Object.fromEntries(
        headers.map((header, index) => [header, cells[index] ?? ""]),
      );
    }),
  };
}

function validateInteractionLedgerRows(
  rows,
  { headers, sourceLineMax = MAX_SOURCE_LINE },
) {
  for (const column of REQUIRED_INTERACTION_COLUMNS) {
    if (!headers.includes(column)) {
      throw new Error(`Missing interaction ledger column: ${column}`);
    }
  }

  if (headers.length !== REQUIRED_INTERACTION_COLUMNS.length) {
    throw new Error("Interaction ledger has unexpected extra columns");
  }
  for (const [index, header] of headers.entries()) {
    if (header !== REQUIRED_INTERACTION_COLUMNS[index]) {
      throw new Error(`Unexpected interaction ledger header order: ${header}`);
    }
  }

  const seenIds = new Set();
  for (const row of rows) {
    if (!/^INT-L\d+-[A-F0-9]{10}$/u.test(row.interaction_id)) {
      throw new Error(`Invalid interaction ID format: ${row.interaction_id}`);
    }
    if (seenIds.has(row.interaction_id)) {
      throw new Error("Duplicate interaction IDs found");
    }
    seenIds.add(row.interaction_id);

    const lineNumber = Number(row.source_line);
    if (
      !Number.isInteger(lineNumber) ||
      lineNumber < 1 ||
      lineNumber > sourceLineMax
    ) {
      throw new Error(`Invalid interaction evidence line: ${row.source_line}`);
    }

    if (!ALLOWED_CATEGORIES.has(row.category)) {
      throw new Error(`Unexpected interaction category: ${row.category}`);
    }

    if (!ALLOWED_EVENT_TYPES.has(row.event_type)) {
      throw new Error(`Unexpected interaction event type: ${row.event_type}`);
    }

    if (!ALLOWED_CONTROL_TYPES.has(row.control_type)) {
      throw new Error(
        `Unexpected interaction control type: ${row.control_type}`,
      );
    }

    for (const column of [
      "control_identity",
      "handler_identity",
      "expected_behavior",
      "category",
      "event_type",
      "control_type",
    ]) {
      const value = row[column];
      if (EMAIL_PATTERN.test(value) || LONG_DIGIT_PATTERN.test(value)) {
        throw new Error(
          `Forbidden sensitive pattern in ${row.interaction_id} ${column}`,
        );
      }
    }
  }
}

export function validateInteractionLedgerFile({
  sourcePath = SOURCE_PATH,
  ledgerPath = INTERACTION_LEDGER_PATH,
  mode = process.env.ASTER_PRODUCT_TRUTH_MODE,
} = {}) {
  const activeMode = mode === PRODUCT_TRUTH_PORTABLE_MODE ? mode : "strict";
  if (activeMode === PRODUCT_TRUTH_PORTABLE_MODE) {
    const artifactHash = computeLedgerHash(ledgerPath);
    if (artifactHash !== EXPECTED_INTERACTION_LEDGER_SHA256) {
      throw new Error(
        `Unexpected interaction ledger artifact digest for ${ledgerPath}`,
      );
    }

    const { headers, rows } = readLedgerRows(ledgerPath);
    if (rows.length !== EXPECTED_INTERACTION_LEDGER_ROWS) {
      throw new Error("Unexpected interaction ledger row count");
    }
    validateInteractionLedgerRows(rows, { headers });

    return {
      sourceVerified: false,
      artifactHash,
      rowCount: rows.length,
      categories: [...new Set(rows.map((row) => row.category))].sort(),
    };
  }

  const sourceHash = computeSourceHash(sourcePath);
  if (sourceHash !== EXPECTED_SOURCE_HASH) {
    throw new Error(`Unexpected source hash for ${sourcePath}`);
  }

  const generatedRows = generateInteractionRows(sourcePath);
  if (generatedRows.length !== EXPECTED_INTERACTION_LEDGER_ROWS) {
    throw new Error(
      `Unexpected interaction row count: ${generatedRows.length}`,
    );
  }
  const generatedCsv = interactionRowsToCsv(generatedRows).trim();
  const sourceLines = readSourceLines(sourcePath);
  const { headers, rows } = readLedgerRows(ledgerPath);
  if (rows.length !== EXPECTED_INTERACTION_LEDGER_ROWS) {
    throw new Error("Unexpected interaction ledger row count");
  }
  validateInteractionLedgerRows(rows, {
    headers,
    sourceLineMax: sourceLines.length,
  });

  const committedCsv = interactionRowsToCsv(rows).trim();
  if (committedCsv !== generatedCsv) {
    throw new Error(
      "Interaction ledger is not the deterministic output of the generator",
    );
  }

  return {
    sourceVerified: true,
    sourceHash,
    rowCount: rows.length,
    categories: [...new Set(rows.map((row) => row.category))].sort(),
  };
}
