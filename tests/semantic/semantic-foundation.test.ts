import { describe, expect, it } from "vitest";
import { validateSemanticFoundation } from "../../scripts/semantic/validate-semantic-foundation.mjs";

describe("Layer 1 semantic foundation", () => {
  it("passes governed Redshift semantic artifact validation", () => {
    const result = validateSemanticFoundation();

    expect(result.migrations).toEqual([
      "001_restricted_staging_references.sql",
      "002_conformed_dimensions_facts.sql",
      "003_governed_metric_api_views.sql",
      "004_audit_config_objects.sql",
      "005_least_privilege_grants.sql",
      "006_m4_hitech_operational_summary.sql",
    ]);
    expect(result.metricContracts).toEqual([
      "D1",
      "D9",
      "G3",
      "U1",
      "U15",
      "U2",
      "U3",
    ]);
    expect(result.operationalSummaryMetricIds).toEqual([
      "U1",
      "U2",
      "U3",
      "U15",
    ]);
    expect(result.operationalSummaryPrivacyClass).toBe("AGGREGATE_ONLY");
    expect(result.operationalSummaryPatientColumnHits).toEqual([]);
    expect(result.operationalSummaryUnsupportedFilterMode).toBe("FAIL_CLOSED");
    expect(result.operationalSummaryPetPreAggregatedBeforeCapabilityJoin).toBe(
      true,
    );
    expect(result.operationalSummaryPetAmbiguityFailsClosed).toBe(true);
    expect(result.operationalSummaryFreshnessUsesSeverityRank).toBe(true);
    expect(result.operationalSummaryFreshnessNoLexicalCollapse).toBe(true);
    expect(result.blockedMetricIds).toEqual(
      expect.arrayContaining(["G1", "X1", "X4"]),
    );
    expect(result.lineageArtifact).toBe(
      "docs/data/semantic_lineage_matrix.json",
    );
    expect(result.lineageRows).toBe(56);
    expect(result.lineageMetricIds).toHaveLength(56);
    expect(new Set(result.lineageMetricIds).size).toBe(56);
    expect(result.lineageForbiddenFieldHits).toEqual([]);
    expect(result.unregisteredEvidenceIds).toEqual([]);
    expect(result.servedBlockedMetricIds).toEqual([]);
    expect(result.grantedBlockedMetricViews).toEqual([]);
    expect(result.assertionCount).toBeGreaterThanOrEqual(12);
  });
});
