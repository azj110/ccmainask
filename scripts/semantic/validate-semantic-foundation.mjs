import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MIGRATION_DIR = join(REPO_ROOT, "infra", "redshift", "migrations");
const ASSERTION_PATH = join(
  REPO_ROOT,
  "infra",
  "redshift",
  "assertions",
  "layer1_data_quality_assertions.sql",
);
const CONTRACT_PATH = join(
  REPO_ROOT,
  "docs",
  "data",
  "m3_semantic_view_contracts.json",
);
const LINEAGE_PATH = join(
  REPO_ROOT,
  "docs",
  "data",
  "semantic_lineage_matrix.json",
);
const LEGACY_LINEAGE_CSV_PATH = join(
  REPO_ROOT,
  "docs",
  "data",
  "semantic_lineage_matrix.csv",
);
const REQUIREMENT_LEDGER_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "requirement_ledger.csv",
);
const SOURCE_EVIDENCE_MANIFEST_PATH = join(
  REPO_ROOT,
  "docs",
  "product_truth",
  "source_evidence_manifest.csv",
);

const EXPECTED_MIGRATIONS = [
  "001_restricted_staging_references.sql",
  "002_conformed_dimensions_facts.sql",
  "003_governed_metric_api_views.sql",
  "004_audit_config_objects.sql",
  "005_least_privilege_grants.sql",
  "006_m4_hitech_operational_summary.sql",
];

const REQUIRED_SOURCE_ENTITIES = [
  "opd_captured_ultimate",
  "opvisit",
  "admission_report",
  "octa_care",
  "master",
  "erfootfall_new",
];

const REQUIRED_SCOPE_COLUMNS = [
  "group_key",
  "cluster_key",
  "unit_key",
  "doctor_key",
  "service_line_key",
  "cti_bucket",
];

const FORBIDDEN_SQL_PATTERNS = [
  /\bcopy\b/iu,
  /\bunload\b/iu,
  /\binsert\b/iu,
  /\bupdate\b/iu,
  /\bdelete\b/iu,
  /\bmerge\b/iu,
  /\btruncate\b/iu,
  /\bdrop\b/iu,
  /\balter\s+user\b/iu,
  /\bcreate\s+user\b/iu,
  /\bpassword\b/iu,
  /\bsecret\b/iu,
  /\baccess_key\b/iu,
  /\bsecret_key\b/iu,
];

const PHI_FORBIDDEN_IN_API_VIEWS = [
  /\buhid\b/iu,
  /\bregistrationno\b/iu,
  /\bfirstname\b/iu,
  /\blastname\b/iu,
  /\bphone\b/iu,
  /\bnote\b/iu,
];

const OPERATIONAL_SUMMARY_VIEW_NAME =
  "aster_cc.v_api_operational_summary_hitech_unit_day";
const OPERATIONAL_SUMMARY_METRIC_IDS = ["U1", "U2", "U3", "U15"];

const EXPECTED_METRIC_IDS = [
  "F1",
  "F2",
  "F3",
  "G1",
  "G2",
  "G3",
  "G4",
  "G5",
  "G6",
  "G7",
  "G8",
  "G9",
  "G10",
  "C1",
  "C2",
  "C3",
  "C4",
  "C5",
  "C6",
  "C7",
  "C8",
  "C9",
  "C10",
  "C11",
  "U1",
  "U2",
  "U3",
  "U4",
  "U5",
  "U6",
  "U7",
  "U8",
  "U9",
  "U10",
  "U11",
  "U12",
  "U13",
  "U14",
  "U15",
  "U16",
  "U17",
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "X1",
  "X2",
  "X3",
  "X4",
];

const BLOCKED_METRIC_VIEW_NAMES = {
  G1: "aster_cc.v_api_op_to_ip_hitech_day",
  X4: "aster_cc.v_api_op_to_ip_without_er_hitech_day",
};

const LINEAGE_FORBIDDEN_FIELD_PATTERNS = [
  /evidence_?paths?/iu,
  /evidence_?hash(?:es)?/iu,
  /source_?rows?/iu,
  /source_?paths?/iu,
  /source_?hash(?:es)?/iu,
  /uhid/iu,
  /registration(?:no)?/iu,
  /phone/iu,
  /patient/iu,
];

function readText(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Required semantic artifact is missing: ${filePath}`);
  }

  return readFileSync(filePath, "utf8");
}

function readJson(filePath) {
  return JSON.parse(readText(filePath));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function normalizeSql(sql) {
  return sql
    .replace(/--.*$/gmu, "")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .toLowerCase();
}

function parseCsvRows(text) {
  const [headerLine, ...lines] = text.trim().split(/\r?\n/u);
  const headers = headerLine.split(",");

  return lines.map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(
      headers.map((header, index) => [header, cells[index] ?? ""]),
    );
  });
}

function regexEscape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hasCreateView(sql, viewName) {
  const pattern = new RegExp(
    `\\bcreate\\s+(?:or\\s+replace\\s+)?view\\s+${regexEscape(viewName)}\\b`,
    "iu",
  );
  return pattern.test(sql);
}

function collectLineageForbiddenFieldHits(lineage) {
  const hits = new Set();

  for (const row of lineage.rows ?? []) {
    for (const key of Object.keys(row)) {
      if (
        LINEAGE_FORBIDDEN_FIELD_PATTERNS.some((pattern) => pattern.test(key))
      ) {
        hits.add(`${row.metric_id ?? "UNKNOWN"}.${key}`);
      }
    }
  }

  return [...hits].sort();
}

function getEvidenceManifestIds() {
  return new Set(
    parseCsvRows(readText(SOURCE_EVIDENCE_MANIFEST_PATH)).map(
      (row) => row.source_id,
    ),
  );
}

function collectEvidenceIdsFromContracts(contract) {
  const evidenceIds = [];

  for (const viewContract of contract.view_contracts) {
    evidenceIds.push(...viewContract.evidence_ids);
  }

  for (const decision of contract.blocked_decisions) {
    evidenceIds.push(...(decision.evidence_ids ?? []));
  }

  return evidenceIds;
}

function validateMigrationOrder() {
  const files = readdirSync(MIGRATION_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  assert(
    JSON.stringify(files) === JSON.stringify(EXPECTED_MIGRATIONS),
    `Unexpected migration order or filenames: ${files.join(", ")}`,
  );

  return files;
}

function validateX4ExecutableCoverage({
  stagingSql,
  conformedSql,
  apiSql,
  assertionSql,
}) {
  const requiredPredicates = [
    /admission_from_source_value\s*(?:<>|!=)\s*'emergency'/iu,
    /admission_from_opd_source_value\s*(?:<>|!=)\s*'emergency'/iu,
    /(?:er_number_source_value\s+is\s+null|coalesce\s*\(\s*trim\s*\(\s*er_number_source_value\s*\)\s*,\s*''\s*\)\s*=\s*'')/iu,
  ];

  assert(
    stagingSql.includes("admission_from_opd_source_value"),
    "Served X4 must carry admission_from_opd through restricted staging",
  );
  assert(
    conformedSql.includes("admission_from_opd_source_value"),
    "Served X4 must carry admission_from_opd through conformed facts",
  );
  assert(
    conformedSql.includes("er_number_source_value"),
    "Served X4 must carry ER number through conformed facts",
  );

  for (const pattern of requiredPredicates) {
    assert(
      pattern.test(apiSql),
      `Served X4 API SQL missing executable predicate ${pattern}`,
    );
    assert(
      pattern.test(assertionSql),
      `Served X4 reconciliation assertions missing predicate ${pattern}`,
    );
  }
}

function validateSqlSafety(files, { servedMetricViews, blockedMetricIds }) {
  for (const file of files) {
    const rawSql = readText(join(MIGRATION_DIR, file));
    const sql = normalizeSql(rawSql);

    for (const pattern of FORBIDDEN_SQL_PATTERNS) {
      assert(
        !pattern.test(sql),
        `${file} contains forbidden SQL pattern ${pattern}`,
      );
    }

    const createMatches = [
      ...sql.matchAll(
        /\bcreate\s+(?:or\s+replace\s+)?(?:table|view)\s+(?:if\s+not\s+exists\s+)?([a-z0-9_]+\.[a-z0-9_]+)/giu,
      ),
    ];
    if (file !== "005_least_privilege_grants.sql") {
      assert(
        createMatches.length > 0,
        `${file} must create or replace at least one object`,
      );
    }

    for (const match of createMatches) {
      const objectName = match[1];
      assert(
        objectName.startsWith("aster_cc."),
        `${file} creates object outside aster_cc: ${objectName}`,
      );
      assert(
        /^aster_cc\.[a-z][a-z0-9_]*$/u.test(objectName),
        `${file} uses a non-governed object name: ${objectName}`,
      );
    }
  }

  const stagingSql = normalizeSql(
    readText(join(MIGRATION_DIR, EXPECTED_MIGRATIONS[0])),
  );
  for (const sourceEntity of REQUIRED_SOURCE_ENTITIES) {
    assert(
      stagingSql.includes(sourceEntity),
      `Staging references must include supported source entity ${sourceEntity}`,
    );
  }

  const conformedSql = normalizeSql(
    readText(join(MIGRATION_DIR, EXPECTED_MIGRATIONS[1])),
  );
  for (const column of REQUIRED_SCOPE_COLUMNS) {
    assert(
      conformedSql.includes(column),
      `Conformed facts and targets must include row-scope column ${column}`,
    );
  }

  for (const required of [
    "bridge_unit_service_capability",
    "dim_opp_classification",
    "dim_cti_value_profile",
    "dim_lost_reason_normalization",
    "metric_targets",
    "target_value decimal",
    "is_configured boolean",
    "target_value decimal(18, 6)",
    "effective_start_date date not null",
    "effective_end_date date",
  ]) {
    assert(
      conformedSql.includes(required),
      `Conformed SQL is missing ${required}`,
    );
  }

  const governedMetricApiSql = normalizeSql(
    readText(join(MIGRATION_DIR, "003_governed_metric_api_views.sql")),
  );
  const operationalSummarySql = normalizeSql(
    readText(join(MIGRATION_DIR, "006_m4_hitech_operational_summary.sql")),
  );
  const apiSql = `${governedMetricApiSql}\n${operationalSummarySql}`;
  const requiredApiViews = [
    "v_api_op_footfall_hitech_day",
    "v_api_pet_visibility_hitech_day",
    "v_api_operational_summary_hitech_unit_day",
    "v_restricted_patient_event_trace",
  ];
  if (servedMetricViews.has("X4")) {
    requiredApiViews.push("v_api_op_to_ip_without_er_hitech_day");
  }

  for (const viewName of requiredApiViews) {
    assert(apiSql.includes(viewName), `Metric SQL is missing ${viewName}`);
  }

  const aggregateViewSql = `${
    governedMetricApiSql.split(
      "create or replace view aster_cc.v_restricted_patient_event_trace",
    )[0]
  }\n${operationalSummarySql}`;
  for (const pattern of PHI_FORBIDDEN_IN_API_VIEWS) {
    assert(
      !pattern.test(aggregateViewSql),
      `Aggregate API views expose PHI-like field ${pattern}`,
    );
  }

  const assertionSql = normalizeSql(readText(ASSERTION_PATH));
  if (servedMetricViews.has("X4")) {
    validateX4ExecutableCoverage({
      stagingSql,
      conformedSql,
      apiSql,
      assertionSql,
    });
  }
  assert(
    apiSql.includes("is_unit_service_capable"),
    "PET view must check unit-service capability",
  );
  const operationalSummaryValidation = validateOperationalSummarySql(
    operationalSummarySql,
  );

  const auditSql = normalizeSql(
    readText(join(MIGRATION_DIR, EXPECTED_MIGRATIONS[3])),
  );
  for (const required of [
    "metric_view_contract_registry",
    "role_action_routing_config",
    "semantic_event_audit",
    "unresolved_decision_registry",
    "dq_assertion_registry",
  ]) {
    assert(
      auditSql.includes(required),
      `Audit/config SQL is missing ${required}`,
    );
  }

  const grantsSql = normalizeSql(
    readText(join(MIGRATION_DIR, EXPECTED_MIGRATIONS[4])),
  );
  assert(
    grantsSql.includes("aster_cc_read_aggregate"),
    "Aggregate read role grant is missing",
  );
  assert(
    grantsSql.includes("aster_cc_read_patient_detail") &&
      grantsSql.includes("v_restricted_patient_event_trace"),
    "Patient detail grant must be separate",
  );

  const servedBlockedMetricIds = [];
  const grantedBlockedMetricViews = [];
  for (const [metricId, viewName] of Object.entries(
    BLOCKED_METRIC_VIEW_NAMES,
  )) {
    if (!blockedMetricIds.has(metricId)) {
      continue;
    }

    if (servedMetricViews.has(metricId) || hasCreateView(apiSql, viewName)) {
      servedBlockedMetricIds.push(metricId);
    }

    if (grantsSql.includes(viewName)) {
      grantedBlockedMetricViews.push(viewName);
    }
  }

  assert(
    servedBlockedMetricIds.length === 0,
    `Blocked metrics must not be served: ${servedBlockedMetricIds.join(", ")}`,
  );
  assert(
    grantedBlockedMetricViews.length === 0,
    `Blocked metric views must not be granted: ${grantedBlockedMetricViews.join(", ")}`,
  );

  return {
    servedBlockedMetricIds,
    grantedBlockedMetricViews,
    ...operationalSummaryValidation,
  };
}

function validateOperationalSummarySql(sql) {
  assert(
    hasCreateView(sql, OPERATIONAL_SUMMARY_VIEW_NAME),
    "Operational summary SQL must create the m4 Hitech unit view",
  );
  assert(
    sql.includes("unit_key = 'hitech'"),
    "Operational summary SQL must anchor Hitech by unit_key",
  );
  assert(
    sql.includes("'hitech city'") && sql.includes("source_filter"),
    "Operational summary SQL must preserve the HITECH CITY source filter attestation",
  );
  assert(
    sql.includes("'aggregate_only'::varchar(32) as privacy_class"),
    "Operational summary SQL must emit AGGREGATE_ONLY privacy class",
  );
  assert(
    sql.includes("bridge_unit_service_capability") &&
      sql.includes("effective_start_date") &&
      sql.includes("effective_end_date"),
    "Operational summary SQL must gate PET by effective unit capability",
  );
  assert(
    /'u1'::varchar\(32\)[\s\S]*admission_count::decimal\(18,\s*6\)\s*\/\s*nullif\(d\.op_billed_count,\s*0\)/iu.test(
      sql,
    ),
    "U1 must be admission_count/nullif(op_billed_count, 0)",
  );
  assert(
    /'u2'::varchar\(32\)[\s\S]*d\.admission_count::decimal\(18,\s*6\)\s+as\s+metric_value/iu.test(
      sql,
    ),
    "U2 must be sum admission_count",
  );
  assert(
    /'u3'::varchar\(32\)[\s\S]*d\.op_billed_count::decimal\(18,\s*6\)\s+as\s+metric_value/iu.test(
      sql,
    ),
    "U3 must be op_billed_count and must not relabel D1",
  );
  assert(
    !/'d1'::varchar\(32\)[\s\S]*'u3'/iu.test(sql),
    "Operational summary SQL must not relabel existing D1 as U3",
  );
  assert(
    /'u15'::varchar\(32\)[\s\S]*p\.pet_converted_count::decimal\(18,\s*6\)\s*\/\s*nullif\(p\.pet_advised_count,\s*0\)/iu.test(
      sql,
    ),
    "U15 must be PET converted/nullif(PET advised, 0)",
  );
  assert(
    /pet_fact_day\s+as\s*\([\s\S]*sum\s*\(\s*coalesce\s*\(\s*f\.pet_converted_count,\s*0\s*\)\s*\)[\s\S]*sum\s*\(\s*coalesce\s*\(\s*f\.pet_advised_count,\s*0\s*\)\s*\)/iu.test(
      sql,
    ),
    "Operational summary PET facts must be pre-aggregated before capability resolution",
  );
  assert(
    /pet_capability_resolution\s+as\s*\([\s\S]*count\s*\(\s*c\.unit_key\s*\)\s+as\s+match_count[\s\S]*max\s*\(\s*case\s+when\s+c\.is_capable[\s\S]*as\s+max_is_capable[\s\S]*from\s+pet_fact_day\s+p[\s\S]*bridge_unit_service_capability/iu.test(
      sql,
    ),
    "Operational summary PET capability resolution must use match_count and max_is_capable after pre-aggregation",
  );
  assert(
    sql.includes("min_is_capable") &&
      sql.includes("pet_capability_conflict") &&
      sql.includes("pet_capability_unresolved") &&
      /r\.match_count\s*<>\s*1[\s\S]*'source_blocked'/iu.test(sql),
    "Operational summary PET ambiguity must fail closed with explicit governed status",
  );
  assert(
    sql.includes("freshness_rank") &&
      sql.includes("greatest(") &&
      sql.includes("else 99") &&
      sql.includes("when 99 then 'source_blocked'"),
    "Operational summary freshness must use explicit severity rank and fail-block unknown statuses",
  );
  assert(
    !/\bmin\s*\(\s*f\.freshness_status\s*\)/iu.test(sql) &&
      !/\bleast\s*\(/iu.test(sql),
    "Operational summary freshness must not use lexical min/least aggregation",
  );

  const metricIdHits = [
    ...new Set(
      [
        ...sql.matchAll(
          /'((?:u1|u2|u3|u15))'::varchar\(32\)\s+as\s+metric_id/giu,
        ),
      ]
        .map((match) => match[1].toUpperCase())
        .sort(),
    ),
  ];
  assert(
    JSON.stringify(metricIdHits) ===
      JSON.stringify(OPERATIONAL_SUMMARY_METRIC_IDS.slice().sort()),
    `Operational summary SQL metric IDs are invalid: ${metricIdHits.join(", ")}`,
  );

  const operationalSummaryPatientColumnHits = [];
  for (const pattern of PHI_FORBIDDEN_IN_API_VIEWS) {
    if (pattern.test(sql)) {
      operationalSummaryPatientColumnHits.push(pattern.toString());
    }
  }
  assert(
    operationalSummaryPatientColumnHits.length === 0,
    `Operational summary view exposes forbidden fields: ${operationalSummaryPatientColumnHits.join(", ")}`,
  );

  return {
    operationalSummaryMetricIds: OPERATIONAL_SUMMARY_METRIC_IDS,
    operationalSummaryPrivacyClass: "AGGREGATE_ONLY",
    operationalSummaryPatientColumnHits,
    operationalSummaryPetPreAggregatedBeforeCapabilityJoin: true,
    operationalSummaryPetAmbiguityFailsClosed: true,
    operationalSummaryFreshnessUsesSeverityRank: true,
    operationalSummaryFreshnessNoLexicalCollapse: true,
  };
}

function validateContracts() {
  const contract = readJson(CONTRACT_PATH);
  assert(contract.schema === "aster_cc", "Contract schema must be aster_cc");
  assert(
    contract.artifact_status === "DESIGN_ONLY_NOT_DEPLOYED",
    "Contract must be marked design-only",
  );
  assert(
    JSON.stringify(contract.source_value_policies.cti_domain) ===
      JSON.stringify(["Corporate", "Cash", "TPA", "Insurance"]),
    "CTI domain must be Corporate/Cash/TPA/Insurance",
  );
  assert(
    contract.source_value_policies.cti_mapping_status ===
      "PROFILED_APPROVAL_REQUIRED",
    "CTI source mappings must remain profiled/approval-required",
  );

  const flattenedContracts = contract.view_contracts.flatMap((viewContract) =>
    viewContract.metric_ids.map((metricId) => ({
      metricId,
      viewName: viewContract.view_name,
      privacyClass: viewContract.privacy_class,
      evidenceIds: viewContract.evidence_ids,
    })),
  );
  const metricContracts = flattenedContracts
    .map((entry) => entry.metricId)
    .sort();

  for (const required of ["D1", "G3", "U1", "U2", "U3", "U15", "D9"]) {
    assert(
      metricContracts.includes(required),
      `Missing tracer contract for ${required}`,
    );
  }
  for (const blocked of ["G1", "X4"]) {
    assert(
      !metricContracts.includes(blocked),
      `${blocked} must not have a served view contract`,
    );
  }

  for (const entry of flattenedContracts) {
    assert(
      entry.viewName.startsWith("aster_cc."),
      `${entry.metricId} view is outside aster_cc`,
    );
    assert(
      entry.privacyClass === "AGGREGATE_ONLY",
      `${entry.metricId} is not aggregate-only`,
    );
    assert(
      entry.evidenceIds.length > 0,
      `${entry.metricId} lacks evidence IDs`,
    );
  }
  const operationalSummaryContract = contract.view_contracts.find(
    (viewContract) => viewContract.view_name === OPERATIONAL_SUMMARY_VIEW_NAME,
  );
  assert(
    operationalSummaryContract,
    "Missing operational summary view contract",
  );
  assert(
    JSON.stringify(operationalSummaryContract.metric_ids.slice().sort()) ===
      JSON.stringify(OPERATIONAL_SUMMARY_METRIC_IDS.slice().sort()),
    "Operational summary contract must expose exact U1, U2, U3, U15 IDs",
  );
  assert(
    operationalSummaryContract.unsupported_filter_mode === "FAIL_CLOSED",
    "Operational summary unsupported filters must fail closed",
  );
  assert(
    operationalSummaryContract.live_execution_status ===
      "UNAVAILABLE_IN_ISOLATED_WORKTREE",
    "Operational summary contract must mark live execution unavailable",
  );

  assert(
    contract.patient_detail_contract.separate_grant_required === true,
    "Patient detail contract must require separate grants",
  );
  for (const blocked of ["G1", "X4"]) {
    assert(
      contract.blocked_decisions.some(
        (decision) =>
          decision.affected_metric_ids.includes(blocked) &&
          decision.status === "BLOCKED",
      ),
      `${blocked} must remain explicitly blocked in contract metadata`,
    );
  }
  assert(
    contract.blocked_decisions.some(
      (decision) =>
        decision.decision_id === "OQ2" &&
        decision.affected_metric_ids.includes("X1") &&
        decision.status === "BLOCKED",
    ),
    "Radiation Oncology X1 must remain explicitly blocked",
  );

  return {
    contract,
    metricContracts,
    servedMetricViews: new Map(
      flattenedContracts.map((entry) => [entry.metricId, entry.viewName]),
    ),
    blockedContractMetricIds: contract.blocked_decisions
      .filter((decision) => decision.status === "BLOCKED")
      .flatMap((decision) => decision.affected_metric_ids),
  };
}

function validateLineage() {
  const ledgerRows = parseCsvRows(readText(REQUIREMENT_LEDGER_PATH));
  const ledgerIds = ledgerRows.map((row) => row.id).sort();
  assert(
    JSON.stringify(ledgerIds) ===
      JSON.stringify(EXPECTED_METRIC_IDS.slice().sort()),
    "Requirement ledger no longer matches expected 56 metric IDs",
  );

  assert(
    !existsSync(LEGACY_LINEAGE_CSV_PATH),
    "Legacy ignored CSV lineage artifact must be removed; use semantic_lineage_matrix.json",
  );

  const lineage = readJson(LINEAGE_PATH);
  assert(
    lineage.artifact === "semantic_lineage_matrix",
    "Lineage JSON artifact name is invalid",
  );
  assert(Array.isArray(lineage.rows), "Lineage JSON must expose a rows array");

  const lineageForbiddenFieldHits = collectLineageForbiddenFieldHits(lineage);
  assert(
    lineageForbiddenFieldHits.length === 0,
    `Lineage JSON contains forbidden PHI/source fields: ${lineageForbiddenFieldHits.join(", ")}`,
  );

  const lineageRows = lineage.rows;
  const lineageIds = lineageRows.map((row) => row.metric_id).sort();
  assert(
    lineageRows.length === 56,
    `Expected 56 lineage rows, found ${lineageRows.length}`,
  );
  assert(
    new Set(lineageIds).size === 56,
    `Expected 56 unique lineage metric IDs, found ${new Set(lineageIds).size}`,
  );
  assert(
    JSON.stringify(lineageIds) ===
      JSON.stringify(EXPECTED_METRIC_IDS.slice().sort()),
    "Lineage matrix must be keyed to every metric ID",
  );

  for (const row of lineageRows) {
    assert(
      Array.isArray(row.evidence_ids),
      `${row.metric_id} evidence IDs must be an array`,
    );
    assert(row.evidence_ids.length > 0, `${row.metric_id} lacks evidence IDs`);
    assert(
      /^(TBD|BLOCKED|FOUNDATION_TRACER)$/u.test(row.serving_contract_status),
      `${row.metric_id} has invalid serving contract status ${row.serving_contract_status}`,
    );
  }

  const tracerIds = ["D1", "G3", "U1", "U2", "U3", "U15", "D9"];
  for (const tracerId of tracerIds) {
    const row = lineageRows.find((entry) => entry.metric_id === tracerId);
    assert(row, `Missing tracer lineage for ${tracerId}`);
    assert(
      row.serving_contract_status === "FOUNDATION_TRACER",
      `${tracerId} must be marked as a tracer contract`,
    );
  }
  for (const blockedId of ["G1", "X4"]) {
    const row = lineageRows.find((entry) => entry.metric_id === blockedId);
    assert(row, `Missing blocked lineage for ${blockedId}`);
    assert(
      row.serving_contract_status === "BLOCKED",
      `${blockedId} must remain blocked`,
    );
  }

  const fabricatedRows = lineageRows.filter(
    (row) =>
      !tracerIds.includes(row.metric_id) &&
      row.serving_contract_status.startsWith("FOUNDATION_TRACER"),
  );
  assert(
    fabricatedRows.length === 0,
    `Only the minimal tracer set may have concrete contracts: ${fabricatedRows
      .map((row) => row.metric_id)
      .join(", ")}`,
  );

  const blockedMetricIds = lineageRows
    .filter((row) => row.serving_contract_status === "BLOCKED")
    .map((row) => row.metric_id)
    .sort();
  for (const blockedId of ["G1", "X1", "X4"]) {
    assert(
      blockedMetricIds.includes(blockedId),
      `${blockedId} must remain blocked in lineage`,
    );
  }

  return {
    lineageRows,
    blockedMetricIds,
    lineageMetricIds: lineageIds,
    lineageForbiddenFieldHits,
  };
}

function validateAssertions() {
  const assertionSql = readText(ASSERTION_PATH).toLowerCase();
  const assertionCount = (assertionSql.match(/assertion:/giu) ?? []).length;
  assert(
    assertionCount >= 12,
    `Expected at least 12 assertions, found ${assertionCount}`,
  );

  for (const required of [
    "unique_dim_unit",
    "referential_integrity",
    "capability_eligibility",
    "nonnegative",
    "pet_converted_within_advised",
    "freshness_status",
    "pet_capability_effective_overlap",
    "pet_capability_effective_duplicate",
    "m4_operational_summary_u15_governed_nulls",
    "source_to_serving",
    "nullable_target",
    "effective_dates",
    "lost_reason_raw_preserved",
  ]) {
    assert(assertionSql.includes(required), `Assertions missing ${required}`);
  }

  return assertionCount;
}

function validateEvidenceReferences(contract, lineageRows) {
  const manifestIds = getEvidenceManifestIds();
  const referencedEvidenceIds = [
    ...collectEvidenceIdsFromContracts(contract),
    ...lineageRows.flatMap((row) => row.evidence_ids),
  ];
  const unregisteredEvidenceIds = [
    ...new Set(
      referencedEvidenceIds.filter(
        (evidenceId) => !manifestIds.has(evidenceId),
      ),
    ),
  ].sort();
  const legacyEvidenceIds = referencedEvidenceIds.filter((evidenceId) =>
    /^E10[1-6]$/u.test(evidenceId),
  );

  assert(
    legacyEvidenceIds.length === 0,
    `Legacy unregistered evidence IDs remain: ${[...new Set(legacyEvidenceIds)]
      .sort()
      .join(", ")}`,
  );
  assert(
    unregisteredEvidenceIds.length === 0,
    `Evidence IDs missing from source manifest: ${unregisteredEvidenceIds.join(", ")}`,
  );

  return unregisteredEvidenceIds;
}

export function validateSemanticFoundation() {
  const migrations = validateMigrationOrder();
  const {
    contract,
    metricContracts,
    servedMetricViews,
    blockedContractMetricIds,
  } = validateContracts();
  const {
    lineageRows,
    blockedMetricIds,
    lineageMetricIds,
    lineageForbiddenFieldHits,
  } = validateLineage();
  const unregisteredEvidenceIds = validateEvidenceReferences(
    contract,
    lineageRows,
  );
  const allBlockedMetricIds = new Set([
    ...blockedMetricIds,
    ...blockedContractMetricIds,
  ]);
  const {
    servedBlockedMetricIds,
    grantedBlockedMetricViews,
    operationalSummaryMetricIds,
    operationalSummaryPrivacyClass,
    operationalSummaryPatientColumnHits,
    operationalSummaryPetPreAggregatedBeforeCapabilityJoin,
    operationalSummaryPetAmbiguityFailsClosed,
    operationalSummaryFreshnessUsesSeverityRank,
    operationalSummaryFreshnessNoLexicalCollapse,
  } = validateSqlSafety(migrations, {
    servedMetricViews,
    blockedMetricIds: allBlockedMetricIds,
  });
  const assertionCount = validateAssertions();

  return {
    migrations,
    metricContracts,
    blockedMetricIds,
    lineageArtifact: "docs/data/semantic_lineage_matrix.json",
    lineageRows: lineageRows.length,
    lineageMetricIds,
    lineageForbiddenFieldHits,
    unregisteredEvidenceIds,
    servedBlockedMetricIds,
    grantedBlockedMetricViews,
    operationalSummaryMetricIds,
    operationalSummaryPrivacyClass,
    operationalSummaryPatientColumnHits,
    operationalSummaryPetPreAggregatedBeforeCapabilityJoin,
    operationalSummaryPetAmbiguityFailsClosed,
    operationalSummaryFreshnessUsesSeverityRank,
    operationalSummaryFreshnessNoLexicalCollapse,
    operationalSummaryUnsupportedFilterMode: "FAIL_CLOSED",
    assertionCount,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = validateSemanticFoundation();
  console.log(JSON.stringify(result, null, 2));
}
