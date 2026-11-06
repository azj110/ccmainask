/* =====================================================================
   OCTA Insight Rule Engine · v2.1 — TOTAL STATE-SPACE COVERAGE + GROUP (multi-unit) LAYER
   Implements + extends: OCTA-Insight-Rule-Engine-Spec.md (Prodigy Health)

   v2 model: every rule FAMILY is a state machine over three dimensions —
     BAND  : per-family levels (e.g. CRITICAL / WARN / OK / EXCELLENT)
     TREND : WORSENING / FLAT / IMPROVING / NO_HISTORY
     DATA  : OK / SMALL_N / MISSING  (+ family-specific CONFLICT)
   Every (band × trend × data) cell resolves to {severity, text, actions}
   via: exact cell key -> band template + trend suffix -> global fallback.
   validateCoverage() enumerates the full space and throws on any gap, so
   exhaustiveness is proven programmatically, not claimed.

   API:
     OCTARules.evaluate(dataset, cfgOverrides?, prevStates?) ->
       { fired, priorities, confirmations, states, suppressed, config, version }
     OCTARules.fromDashboardDB(DB)   adapter for the dashboard's DB object
     OCTARules.validateCoverage()    -> {families, cells, gaps:[]}
     OCTARules.outcomeMatrix()       -> markdown of every permutation's text
   ===================================================================== */
(function (root) {
  "use strict";

  /* ---------------- CONFIG (§3) ---------------- */
  const DEFAULT_CONFIG = {
    ADVISED_NORM_LOW: 0.12,
    ADVISED_NORM_HIGH: 0.15 /* ⚑ sign-off */,
    OPIP_BAND_LOW: 0.1,
    OPIP_BAND_HIGH: 0.15,
    T_STALE: 14,
    T_DEAD: 30,
    ESTIMATE_SLA_H: 48,
    TAGGING_SLA_H: 24,
    ESCALATION_AGE: 14,
    COMPLIANCE_TARGET: 0.85,
    COMPLIANCE_RED: 0.6,
    COMPLIANCE_EXCELLENT: 0.95,
    COMPLIANCE_DROP_PTS: 10,
    CONV_RED: 0.15,
    CONV_OK: 0.35,
    CONV_EXCELLENT: 0.5,
    CONVM_RED: 0.4,
    CONVM_OK: 0.55,
    CONVM_EXCELLENT: 0.7,
    ATTRIB_RED: 0.25,
    ATTRIB_OK: 0.5,
    ATTRIB_EXCELLENT: 0.8,
    STALE_RED: 0.4,
    STALE_WARN: 0.25,
    STALE_EXCELLENT: 0.1,
    EST_RED: 0.1,
    EST_WARN: 0.2,
    EST_EXCELLENT: 0.6,
    TAG_RED: 0.4,
    TAG_WARN: 0.6,
    TAG_EXCELLENT: 0.85,
    NA_RED: 0.25,
    NA_WARN: 0.1,
    NA_EXCELLENT: 0.03,
    LEAK_RED_L: 1.0,
    MISSED_RED_N: 500,
    COACH_RED: 3.0,
    COACH_WARN: 2.0,
    COACH_EVEN: 1.3,
    LOSTC_RED: 0.5,
    LOSTC_WARN: 0.3,
    ORG_WARN: 0.6,
    ORG_EXCELLENT: 0.85,
    SVC_TARGETS: { OPP: 0.08, PET: 0.005, CT: 0.04, MRI: 0.025, PHARM: 0.65 },
    WONPCT_COACH_GAP: 2.0,
    MIN_DENOMINATOR: 20,
    HIVAL_POCKET_FLOOR_L: 10,
    AVG_REALISATION_L: 1.2,
    PRIORITY_MAX_ITEMS: 5,
    TREND_EPS: 0.03,
    ER_ORIGIN_DOMINANCE: 0.4,
  };
  const SEV_W = { RED: 3.0, AMBER: 2.0, INFO: 0, OK: 0, GOOD: 0, DQ: 0 };
  const TREND_F = {
    WORSENING: 1.25,
    FLAT: 1.0,
    IMPROVING: 0.8,
    NO_HISTORY: 1.0,
  };
  const TRENDS = ["WORSENING", "FLAT", "IMPROVING", "NO_HISTORY"];

  /* ---------------- formatting (§3) ---------------- */
  const fmtIN = (n) => Math.round(n).toLocaleString("en-IN");
  const fmtPct = (p) => {
    const v = p * 100;
    return (
      (v < 10 ? (Math.round(v * 10) / 10).toFixed(1) : String(Math.round(v))) +
      "%"
    );
  };
  const fmtL = (l) =>
    l >= 100
      ? "₹" + (l / 100).toFixed(2) + " Cr"
      : l >= 1
        ? "₹" + l.toFixed(2) + " L"
        : "₹" + fmtIN(l * 100000);

  /* token interpolation: templates are strings with {token}s */
  function T(str, ctx) {
    return String(str).replace(/\{(\w+)\}/g, (s, k) =>
      ctx[k] !== undefined ? ctx[k] : s,
    );
  }

  /* trend from a series of the metric (same orientation: higher = same meaning as metric) */
  function trendOf(series, higherIsBetter, eps) {
    if (!series || series.length < 2) return "NO_HISTORY";
    const now = series[series.length - 1];
    const back = series.slice(
      Math.max(0, series.length - 4),
      series.length - 1,
    );
    const prev = back.reduce((a, b) => a + b, 0) / back.length;
    if (prev === 0) return "NO_HISTORY";
    const rel = (now - prev) / Math.abs(prev);
    if (Math.abs(rel) < eps) return "FLAT";
    const up = rel > 0;
    return up === higherIsBetter ? "IMPROVING" : "WORSENING";
  }
  const TREND_SUFFIX = {
    WORSENING: " Worsening vs last period — escalate in today's huddle.",
    IMPROVING: " Improving vs last period — hold the routine that is working.",
    FLAT: "",
    NO_HISTORY: "",
  };

  /* Rules on conversion figures read the page-filtered cohort the conversion cards show; Compliance
     keeps billed and captured (owner decision, SOURCE_COHORT.md). Absent means data that carries one
     cohort, such as the dashboard DB adapter's cards. A null is unavailable and never falls back. */
  const pageCaptured = (d) =>
    d.pageCaptured === undefined ? d.captured : d.pageCaptured;
  const pageBilled = (d) =>
    d.pageBilled === undefined ? d.billed : d.pageBilled;

  /* ================= FAMILY CATALOG =================
   band.sev ∈ RED|AMBER|OK|GOOD|INFO. text keys: BAND or BAND_TREND.
   Global guarantees: SMALL_N / MISSING / unmatched cells always resolve. */
  const FAMILIES = [
    {
      id: "compliance",
      ruleId: "R-LDG-01/R-CMP-01",
      label: "Prescription capture compliance",
      surface: ["ledger", "compliance", "vitals"],
      queue: true,
      higherIsBetter: true,
      value: (d, m) => m.compliancePct,
      denom: (d) => d.billed,
      series: (d) => d.complianceSeries.map((x) => x / 100),
      atRiskL: (d, m, c) =>
        (d.billed - d.captured) * c.AVG_REALISATION_L * c.OPIP_BAND_LOW,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v < c.COMPLIANCE_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.COMPLIANCE_TARGET },
        { name: "OK", sev: "OK", test: (v) => v < c.COMPLIANCE_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(m.compliancePct),
        gapN: fmtIN(d.billed - d.captured),
        gapPct: fmtPct(1 - m.compliancePct),
        target: fmtPct(c.COMPLIANCE_TARGET),
        atRisk: fmtL(
          (d.billed - d.captured) * c.AVG_REALISATION_L * c.OPIP_BAND_LOW,
        ),
        peak: m.compPeak + "%",
        peakMonth: m.compPeakMonth,
      }),
      text: {
        CRITICAL: {
          h: "Capture compliance at {value} — below the {target} floor by a wide margin; {gapN} OPDs never digitised ({atRisk} of downstream funnel at risk)",
          d: "Run the billed-not-captured recon by coordinator today; this is a coverage failure, not a volume problem.",
          a: [
            {
              label: "Missed captures →",
              kind: "modal",
              target: "billednotcap",
            },
          ],
        },
        WARN: {
          h: "Capture compliance at {value} vs {target} target — {gapN} OPDs ({gapPct}) never captured on OCTA",
          d: "Peak was {peak} in {peakMonth}; close the coordinator coverage gaps before adding volume.",
          a: [
            { label: "Compliance view →", kind: "view", target: "compliance" },
          ],
        },
        WARN_WORSENING: {
          h: "Capture compliance sliding — {value} and falling; {gapN} OPDs missed this window",
          d: "Two consecutive declines. Reset coordinator rosters against the OPD schedule this week.",
          a: [
            { label: "Compliance view →", kind: "view", target: "compliance" },
          ],
        },
        OK: {
          h: "Capture compliance healthy at {value}",
          d: "Inside target. Watch the daily billed-not-captured list to hold it.",
          a: [],
        },
        EXCELLENT: {
          h: "Capture compliance excellent at {value} — best-practice territory",
          d: "Document the current coordinator routine as the unit SOP before it drifts.",
          a: [],
        },
      },
    },

    {
      id: "advisory",
      ruleId: "R-LDG-02",
      label: "IP advisory marking vs norm",
      surface: ["ledger", "conversion", "vitals"],
      queue: true,
      higherIsBetter: true,
      value: (d, m) => m.advisedPct,
      denom: pageCaptured,
      series: null,
      atRiskL: (d, m, c) =>
        Math.max(0, m.unmarkedLo) * c.AVG_REALISATION_L * (d.convPct || 0.25),
      bands: (c) => [
        {
          name: "CRITICAL",
          sev: "RED",
          test: (v) => v < c.ADVISED_NORM_LOW * 0.67,
        },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.ADVISED_NORM_LOW },
        { name: "OK", sev: "OK", test: (v) => v <= c.ADVISED_NORM_HIGH },
        { name: "EXCELLENT", sev: "INFO", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(m.advisedPct),
        normLo: fmtPct(c.ADVISED_NORM_LOW),
        normHi: fmtPct(c.ADVISED_NORM_HIGH),
        expLo: m.expectedAdvLo,
        expHi: m.expectedAdvHi,
        unLo: Math.max(0, m.unmarkedLo),
        unHi: Math.max(0, m.unmarkedHi),
        captured: fmtIN(pageCaptured(d)),
        advised: d.advisedN,
        his: d.hisAdmits,
        factor: Math.max(1, Math.floor(m.undercountFactor)),
        depts: (m.advGapDepts || []).join(", "),
      }),
      text: {
        CRITICAL: {
          h: "Advisory marking at {value} vs the {normLo}–{normHi} norm — ≈{unLo}–{unHi} advice events unlogged",
          d: "~{expLo}–{expHi} of {captured} captured OPDs should carry IP advice; {advised} were marked, yet {his} actually admitted (undercount ≥{factor}×). Advice is given, not recorded. Start with {depts}.",
          a: [
            { label: "Open conversion →", kind: "view", target: "conversion" },
          ],
        },
        WARN: {
          h: "Advisory marking below norm at {value} (norm {normLo}–{normHi}) — ≈{unLo}+ advice events likely unlogged",
          d: "{advised} marked vs ~{expLo} expected. Reinforce marking at the coordinator desk; audit {depts} first.",
          a: [
            { label: "Open conversion →", kind: "view", target: "conversion" },
          ],
        },
        OK: {
          h: "Advisory marking inside the {normLo}–{normHi} norm at {value}",
          d: "Marking discipline holding; funnel numbers downstream are now trustworthy.",
          a: [],
        },
        EXCELLENT: {
          h: "Advisory marking above norm at {value} — verify quality, not just quantity",
          d: "Above {normHi} can mean genuine case-mix or over-marking; sample 20 advised UHIDs for clinical validity before celebrating.",
          a: [
            { label: "Open conversion →", kind: "view", target: "conversion" },
          ],
        },
      },
    },

    {
      id: "conversion",
      ruleId: "R-LDG-03",
      label: "Advised → IP conversion (monthly)",
      surface: ["ledger", "conversion"],
      queue: true,
      higherIsBetter: true,
      value: (d) => d.advIPSeries.slice(-1)[0] / 100,
      denom: (d) => d.advisedN,
      series: (d) => d.advIPSeries.map((x) => x / 100),
      atRiskL: (d, m, c) =>
        d.advisedN * (1 - (d.convPct || 0)) * c.AVG_REALISATION_L * 0.5,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v < c.CONVM_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.CONVM_OK },
        { name: "OK", sev: "OK", test: (v) => v < c.CONVM_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d) => ({
        value: fmtPct(d.advIPSeries.slice(-1)[0] / 100),
        winConv: fmtPct(d.convPct || 0),
        advised: d.advisedN,
        won: d.trackedAdmits,
        pipe: d.pipelineWindowN,
      }),
      text: {
        CRITICAL: {
          h: "Advised→IP conversion critically low at {value} (window: {won} of {advised})",
          d: "Leads are marked but not landing — review SLM follow-up quality and estimate turnaround this week.",
          a: [{ label: "SLM view →", kind: "view", target: "slm" }],
        },
        WARN: {
          h: "Advised→IP conversion at {value} — below the working band (window: {won} of {advised}, {pipe} open)",
          d: "Check estimate SLA and challenge tagging on the open pipeline before judging SLMs.",
          a: [{ label: "Pipeline view →", kind: "view", target: "pipeline" }],
        },
        OK: {
          h: "Advised→IP conversion healthy at {value} (window conversion {winConv})",
          d: "The conversion engine is doing its job; growth comes from feeding it (capture + marking).",
          a: [],
        },
        OK_WORSENING: {
          h: "Advised→IP still healthy at {value} but slipping this month",
          d: "Engine intact; watch estimate turnaround and follow-up completion before it enters the warning band.",
          a: [{ label: "SLM view →", kind: "view", target: "slm" }],
        },
        EXCELLENT: {
          h: "Advised→IP conversion excellent at {value}",
          d: "Bottle this — capture SLM call scripts from top converters for the coaching library.",
          a: [],
        },
      },
    },

    {
      id: "attribution",
      ruleId: "R-LDG-04",
      label: "Funnel attribution (tracked ÷ HIS admits)",
      surface: ["ledger"],
      queue: false,
      higherIsBetter: true,
      value: (d, m) => m.attributionPct,
      denom: (d) => d.hisAdmits,
      series: null,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v < c.ATTRIB_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.ATTRIB_OK },
        { name: "OK", sev: "OK", test: (v) => v < c.ATTRIB_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m) => ({
        value: fmtPct(m.attributionPct),
        tracked: d.trackedAdmits,
        his: d.hisAdmits,
        untracked: d.hisAdmits - d.trackedAdmits,
      }),
      text: {
        CRITICAL: {
          h: "{value} attribution — only {tracked} of {his} HIS admits came via the tracked funnel",
          d: "{untracked} admits invisible to OCTA: mix of never-captured, captured-never-marked, ER-route and direct. Run the reconcile classification.",
          a: [{ label: "Reconcile →", kind: "modal", target: "reconcile" }],
        },
        WARN: {
          h: "Attribution at {value} — {untracked} of {his} admits outside the tracked funnel",
          d: "Improves automatically as capture and marking rise; reconcile monthly to watch the mix shift.",
          a: [{ label: "Reconcile →", kind: "modal", target: "reconcile" }],
        },
        OK: {
          h: "Attribution at {value} — funnel telemetry now decision-grade",
          d: "Most admissions flow through tracked advice; conversion metrics can be trusted for SLM payouts.",
          a: [],
        },
        EXCELLENT: {
          h: "Attribution excellent at {value} — near-complete funnel visibility",
          d: "OCTA is now the system of record for admissions provenance.",
          a: [],
        },
      },
    },

    {
      id: "opipBand",
      ruleId: "R-LDG-05",
      label: "OP→IP vs industry band",
      surface: ["ledger", "vitals"],
      queue: false,
      higherIsBetter: true,
      value: (d, m) => d.opipWithER || m.opipPct,
      denom: pageBilled,
      series: null,
      bands: (c) => [
        { name: "BELOW_BAND", sev: "AMBER", test: (v) => v < c.OPIP_BAND_LOW },
        {
          name: "LOW_END",
          sev: "INFO",
          test: (v) => v < (c.OPIP_BAND_LOW + c.OPIP_BAND_HIGH) / 2,
        },
        { name: "WITHIN", sev: "OK", test: (v) => v <= c.OPIP_BAND_HIGH },
        { name: "ABOVE_BAND", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(d.opipWithER || m.opipPct),
        lo: fmtPct(c.OPIP_BAND_LOW),
        hi: fmtPct(c.OPIP_BAND_HIGH),
        windowVal: fmtPct(m.opipPct),
      }),
      text: {
        BELOW_BAND: {
          h: "OP→IP at {value} — below the {lo}–{hi} industry band",
          d: "Fix upstream first: capture and advisory marking, then SLM conversion; the band is reachable on current volumes.",
          a: [
            { label: "Open conversion →", kind: "view", target: "conversion" },
          ],
        },
        LOW_END: {
          h: "OP→IP at {value} — inside the industry band ({lo}–{hi}) but at its low end",
          d: "This window: {windowVal}. Headroom to band-mid is the size of the marking gap.",
          a: [],
        },
        WITHIN: {
          h: "OP→IP at {value} — comfortably inside the {lo}–{hi} industry band",
          d: "Maintain; shift focus to case-mix value rather than conversion count.",
          a: [],
        },
        ABOVE_BAND: {
          h: "OP→IP at {value} — above the industry band",
          d: "Exceptional; validate ER mix isn't inflating the number before benchmarking claims.",
          a: [],
        },
      },
    },

    {
      id: "stale",
      ruleId: "R-PIP-01",
      label: "Pipeline staleness",
      surface: ["pipeline"],
      queue: true,
      higherIsBetter: false,
      value: (d, m) => m.staleShare,
      denom: (d) => d.pipelineOpenN,
      series: null,
      atRiskL: (d, m) => m.pocketRiskL || 0,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v >= c.STALE_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v >= c.STALE_WARN },
        { name: "OK", sev: "OK", test: (v) => v >= c.STALE_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => {
        const o = m.pockets[0] || {};
        return {
          value: fmtPct(m.staleShare),
          staleN: m.staleN,
          openN: d.pipelineOpenN,
          over1mo: m.over1moN == null ? "Not available" : m.over1moN,
          k: m.pockets.length,
          risk: fmtL(m.pocketRiskL || 0),
          oldDoc: o.doctor || "—",
          oldDept: o.dept || "—",
          oldVal: o.valueL ? fmtL(o.valueL) : "—",
          oldAge: o.avgAge || "—",
          oldSlm: o.slm || "—",
          tstale: c.T_STALE,
        };
      },
      text: {
        CRITICAL: {
          h: "{value} of pipeline is stale — rescue {k} high-value pockets ({risk} at risk)",
          d: "{staleN} of {openN} open leads are aged {tstale} days or more, {over1mo} over 30 days. Oldest: {oldDoc} ({oldDept}), {oldVal}, {oldAge} days old with {oldSlm}.",
          a: [
            {
              label: "Review rescue list →",
              kind: "modal",
              target: "stalehot",
            },
          ],
        },
        WARN: {
          h: "{value} of pipeline aged {tstale} days or more — {k} pockets worth {risk} need calls this week",
          d: "Oldest: {oldDoc} ({oldDept}), {oldAge} days with {oldSlm}. Enforce the {tstale}-day escalation norm.",
          a: [
            {
              label: "Review rescue list →",
              kind: "modal",
              target: "stalehot",
            },
          ],
        },
        OK: {
          h: "Pipeline ageing under control — {value} aged {tstale} days or more",
          d: "Keep the escalation-note norm; day 14 is stale even within the 0–14 day bucket.",
          a: [],
        },
        EXCELLENT: {
          h: "Pipeline exceptionally fresh — only {value} aged {tstale} days or more",
          d: "Velocity is the unit's asset right now; protect SLM bandwidth from admin creep.",
          a: [],
        },
      },
    },

    {
      id: "estimates",
      ruleId: "R-PIP-03",
      label: "Estimate coverage on open pipeline",
      surface: ["pipeline"],
      queue: true,
      higherIsBetter: true,
      value: (d, m) => m.estimateCoverage,
      denom: (d) => d.pipelineOpenN,
      series: null,
      atRiskL: (d, m) => d.pipelineValueL * (1 - m.estimateCoverage),
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v < c.EST_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.EST_WARN },
        { name: "OK", sev: "OK", test: (v) => v < c.EST_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(m.estimateCoverage),
        y: d.estimateYes,
        n: d.pipelineOpenN,
        unval: fmtL(d.pipelineValueL * (1 - m.estimateCoverage)),
        sla: c.ESTIMATE_SLA_H,
      }),
      text: {
        CRITICAL: {
          h: "Estimates on only {value} of pipeline — {unval} moving without a number",
          d: "{y} of {n} open leads carry an estimate. Estimate-given is the strongest single conversion predictor; enforce the {sla}-hour SLA from advice.",
          a: [{ label: "Pipeline view →", kind: "view", target: "pipeline" }],
        },
        WARN: {
          h: "Estimate coverage low at {value} — tighten the {sla}-hour SLA",
          d: "{y} of {n} leads estimated; the uncovered book is {unval}.",
          a: [{ label: "Pipeline view →", kind: "view", target: "pipeline" }],
        },
        OK: {
          h: "Estimate coverage at {value} — inside working norm",
          d: "Track time-to-estimate next; coverage without speed still loses urgent cases.",
          a: [],
        },
        EXCELLENT: {
          h: "Estimate coverage strong at {value}",
          d: "Move the lever to estimate-to-decision time and TPA pre-auth speed.",
          a: [],
        },
      },
    },

    {
      id: "tagging",
      ruleId: "R-PIP-04",
      label: "Challenge-tagging discipline",
      surface: ["pipeline"],
      queue: true,
      higherIsBetter: true,
      value: (d, m) => m.taggedPct,
      denom: (d) => d.pipelineOpenN,
      series: null,
      atRiskL: (d, m) => d.pipelineValueL * (1 - m.taggedPct) * 0.5,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v < c.TAG_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v < c.TAG_WARN },
        { name: "OK", sev: "OK", test: (v) => v < c.TAG_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(1 - m.taggedPct),
        untagged: m.untaggedN,
        notMarked: m.notMarkedN,
        slaT: c.TAGGING_SLA_H,
        slaE: c.ESTIMATE_SLA_H,
        esc: c.ESCALATION_AGE,
      }),
      text: {
        CRITICAL: {
          h: "SLM discipline: {value} of pipeline untagged ({untagged} leads without a workable status)",
          d: '"Not marked" ({notMarked}) is pure CRM indiscipline. Set the norms in tomorrow\'s huddle: estimate within {slaE} h, tag within {slaT} h, escalate at {esc} days.',
          a: [{ label: "Pipeline view →", kind: "view", target: "pipeline" }],
        },
        WARN: {
          h: "{value} of pipeline still untagged — challenge chart only partly usable",
          d: "{untagged} leads without workable status; assign per-SLM tagging quotas this week ({slaT}-hour norm).",
          a: [{ label: "Pipeline view →", kind: "view", target: "pipeline" }],
        },
        OK: {
          h: "Challenge tagging at working level — {value} untagged",
          d: "The challenge chart is now decision-grade; start managing the top blocker category.",
          a: [],
        },
        EXCELLENT: {
          h: "Challenge tagging excellent — {value} untagged",
          d: "Blocker analytics fully trustworthy; consider auto-escalation workflows per challenge type.",
          a: [],
        },
      },
    },

    {
      id: "neverCalled",
      ruleId: "R-SLM-04",
      label: "Advised leads never attempted",
      surface: ["slm"],
      queue: true,
      higherIsBetter: false,
      value: (d, m) => m.neverAttPct,
      denom: (d) => d.neverAttTotal,
      series: (d) => d.neverAttSeriesPct.map((x) => x / 100),
      atRiskL: (d, m, c) =>
        d.neverAttN * c.AVG_REALISATION_L * (d.convPct || 0.25),
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v >= c.NA_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v >= c.NA_WARN },
        { name: "OK", sev: "OK", test: (v) => v >= c.NA_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct(m.neverAttPct),
        n: d.neverAttN,
        erNote:
          d.neverAttERShare >= c.ER_ORIGIN_DOMINANCE
            ? " ER-origin leads dominate; consider excluding ER physicians from SLM assignment rules."
            : "",
      }),
      text: {
        CRITICAL: {
          h: "{n} advised leads never called ({value}) — first-touch is failing",
          d: "Reassign the backlog today and add a next-morning first-call SLA.{erNote}",
          a: [
            { label: "See UHID list →", kind: "modal", target: "notattempted" },
          ],
        },
        WARN: {
          h: "{n} advised leads never called ({value})",
          d: "Zero call attempts — assign owners before the EOD huddle.{erNote}",
          a: [
            { label: "See UHID list →", kind: "modal", target: "notattempted" },
          ],
        },
        OK: {
          h: "Never-attempted down to {value} — first-touch under control",
          d: "Shift focus from attempting to completing (DNP recovery).",
          a: [],
        },
        EXCELLENT: {
          h: "Near-total first-touch coverage — {value} never attempted",
          d: "First-call discipline is a unit strength; publish the routine to other units.",
          a: [],
        },
      },
    },

    {
      id: "recon",
      ruleId: "R-CMP-03/R-CMP-04",
      label: "Recon leakage & missed digitisation",
      surface: ["compliance"],
      queue: true,
      higherIsBetter: false,
      value: (d) => (d.reconCapNotBilled.n + d.reconBilledNotCap.n > 0 ? 1 : 0),
      denom: (d) => d.billed,
      series: null,
      atRiskL: (d, m, c) =>
        d.reconCapNotBilled.valueL +
        d.reconBilledNotCap.n * c.AVG_REALISATION_L * 0.01,
      bands: (c) => [
        {
          name: "CRITICAL",
          sev: "RED",
          test: (v, dd) =>
            dd.reconCapNotBilled.valueL >= c.LEAK_RED_L ||
            dd.reconBilledNotCap.n >= c.MISSED_RED_N,
        },
        {
          name: "WARN",
          sev: "AMBER",
          test: (v, dd) =>
            dd.reconCapNotBilled.n > 0 || dd.reconBilledNotCap.n > 0,
        },
        { name: "CLEAN", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m) => ({
        leak: fmtL(d.reconCapNotBilled.valueL),
        leakN: d.reconCapNotBilled.n,
        missed: fmtIN(d.reconBilledNotCap.n),
        comp: fmtPct(m.compliancePct),
      }),
      text: {
        CRITICAL: {
          h: "{leak} recoverable leakage · {missed} missed captures",
          d: "{leakN} patients captured on OCTA but never billed — hand to billing today. The {missed} billed-but-never-captured are what hold compliance at {comp}.",
          a: [
            { label: "Recon list →", kind: "modal", target: "capnotbilled" },
            {
              label: "Missed captures →",
              kind: "modal",
              target: "billednotcap",
            },
          ],
        },
        WARN: {
          h: "Recon gaps present — {leakN} captured-not-billed ({leak}), {missed} billed-not-captured",
          d: "Small but non-zero; clear both lists in the daily billing huddle.",
          a: [{ label: "Recon list →", kind: "modal", target: "capnotbilled" }],
        },
        CLEAN: {
          h: "Recon clean — HIS and OCTA fully reconciled this window",
          d: "Zero leakage both directions; compliance % is exact, not estimated.",
          a: [],
        },
      },
    },

    {
      id: "coaching",
      ruleId: "R-SLM-03",
      label: "SLM Won% spread",
      surface: ["slm"],
      queue: false,
      higherIsBetter: false,
      value: (d, m) => m.slmCoachRatio,
      denom: (d) =>
        Math.min.apply(
          null,
          (d.slmReport || [{ advised: 0 }]).map((r) => r.advised),
        ),
      series: null,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v >= c.COACH_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v >= c.COACH_WARN },
        { name: "OK", sev: "OK", test: (v) => v > c.COACH_EVEN },
        { name: "EVEN", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m) => ({
        ratio: (m.slmCoachRatio || 1).toFixed(1),
        top: (m.slmTop2 || [])
          .map((x) => x.name + " (" + Math.round(x.wonPct) + "%)")
          .join(" and "),
        bot: (m.slmBot2 || [])
          .map((x) => x.name + " (" + Math.round(x.wonPct) + "%)")
          .join(" and "),
      }),
      text: {
        CRITICAL: {
          h: "Won% splits the team {ratio}× — {top} vs {bot}",
          d: "This is a coaching gap, not a lead-quality gap (similar volumes). Pair bottom with top for call shadowing before adding lead volume.",
          a: [{ label: "SLM view →", kind: "view", target: "slm" }],
        },
        WARN: {
          h: "Won% spread at {ratio}× — {top} outperform {bot}",
          d: "Schedule shadowing and shared call reviews; re-check spread next month.",
          a: [{ label: "SLM view →", kind: "view", target: "slm" }],
        },
        OK: {
          h: "Won% spread moderate at {ratio}×",
          d: "Normal variation; keep monthly calibration in the SLM review.",
          a: [],
        },
        EVEN: {
          h: "Team evenly matched — Won% spread {ratio}×",
          d: "Consistent conversion quality across SLMs; differentiate on volume and speed instead.",
          a: [],
        },
      },
    },

    {
      id: "lostConc",
      ruleId: "R-CNV-02",
      label: "Lost-lead concentration",
      surface: ["conversion"],
      queue: false,
      higherIsBetter: false,
      value: (d, m) => m.lostTopShare,
      denom: (d) => d.lost.n,
      series: null,
      ctxData: true,
      bands: (c) => [
        { name: "CRITICAL", sev: "RED", test: (v) => v >= c.LOSTC_RED },
        { name: "WARN", sev: "AMBER", test: (v) => v >= c.LOSTC_WARN },
        { name: "DIFFUSE", sev: "OK", test: () => true },
      ],
      ctx: (d, m) => ({
        dept: m.lostTopDept,
        share: fmtPct(m.lostTopShare),
        lostN: d.lost.n,
        lostVal: fmtL(d.lost.valueL),
      }),
      text: {
        CRITICAL: {
          h: "{dept} accounts for {share} of lost leads — service-line failure pattern",
          d: "{lostN} lost ({lostVal}). Pull the lost-reason mix for {dept} and review with the department head this week.",
          a: [
            { label: "Lead-lost detail →", kind: "modal", target: "leadlost" },
          ],
        },
        WARN: {
          h: "{dept} dominates the loss list ({share}) — worth a service-line review",
          d: "Check whether reasons cluster (pricing, second opinion, competitor) before escalating.",
          a: [
            { label: "Lead-lost detail →", kind: "modal", target: "leadlost" },
          ],
        },
        DIFFUSE: {
          h: "Lead losses diffuse across departments — no single service-line pattern",
          d: "Manage by reason instead: the top lost-reason category is the actionable axis this window.",
          a: [
            { label: "Lead-lost detail →", kind: "modal", target: "leadlost" },
          ],
        },
      },
    },

    {
      id: "effort",
      ruleId: "R-SLM-02",
      label: "SLM effort share (inorganic conversions)",
      surface: ["slm"],
      queue: false,
      higherIsBetter: true,
      value: (d) => d.inorganicShare,
      denom: (d) => d.neverAttTotal,
      series: null,
      bands: (c) => [
        { name: "WARN", sev: "AMBER", test: (v) => v < c.ORG_WARN },
        { name: "OK", sev: "OK", test: (v) => v < c.ORG_EXCELLENT },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d) => ({
        value: fmtPct(d.inorganicShare),
        fu: d.fuPerConv,
        naOld: d.neverAttSeriesPct[0] + "%",
        naNew: d.neverAttSeriesPct.slice(-1)[0] + "%",
      }),
      text: {
        WARN: {
          h: "Only {value} of conversions follow an SLM touch — effort attribution unclear",
          d: "Either organic demand is strong or follow-ups aren't logged; audit FollowUp capture before judging the team.",
          a: [{ label: "SLM view →", kind: "view", target: "slm" }],
        },
        OK: {
          h: "{value} of conversions follow an SLM touch",
          d: "Healthy effort linkage at ~{fu} follow-up per conversion.",
          a: [],
        },
        EXCELLENT: {
          h: "SLM effort is working: {value} of conversions came after a follow-up; never-attempted fell {naOld} → {naNew}",
          d: "At ~{fu} follow-up per conversion the effort is efficient; the remaining never-attempted leads are the cheapest wins.",
          a: [],
        },
      },
    },
  ];

  /* per-service family generator (covers OPP/PET/CT/MRI/PHARM incl. unbound state) */
  ["OPP", "PET", "CT", "MRI", "PHARM"].forEach((svc) => {
    FAMILIES.push({
      id: "svc_" + svc,
      ruleId: "R-VIT-SVC",
      label: "OP → " + svc + " conversion",
      surface: ["vitals"],
      queue: false,
      higherIsBetter: true,
      value: (d) =>
        d.services && d.services[svc] != null ? d.services[svc] : null,
      denom: (d) => d.billed,
      series: null,
      bands: (c) => [
        {
          name: "WARN",
          sev: "AMBER",
          test: (v) => v < c.SVC_TARGETS[svc] * 0.7,
        },
        { name: "OK", sev: "OK", test: (v) => v <= c.SVC_TARGETS[svc] * 1.2 },
        { name: "EXCELLENT", sev: "GOOD", test: () => true },
      ],
      ctx: (d, m, c) => ({
        value: fmtPct((d.services && d.services[svc]) || 0),
        target: fmtPct(c.SVC_TARGETS[svc]),
        svc: svc,
        outside:
          svc === "PHARM"
            ? " ≈" +
              fmtPct(1 - ((d.services && d.services.PHARM) || 0)) +
              " buying outside."
            : "",
      }),
      missingText: {
        h: "OP → " + svc + " — binds to the " + svc + " service dataset",
        d: "Rendered from sample config until the feed connects; excluded from priorities.",
        a: [],
      },
      text: {
        WARN: {
          h: "OP → {svc} at {value} — below the {target} unit target",
          d: "Check advice capture for this service and in-house routing.{outside}",
          a: [
            { label: "Open conversion →", kind: "view", target: "conversion" },
          ],
        },
        OK: {
          h: "OP → {svc} at {value} — on target ({target})",
          d: "Maintain.{outside}",
          a: [],
        },
        EXCELLENT: {
          h: "OP → {svc} above target at {value}",
          d: "Verify capacity can absorb the routing before pushing further.{outside}",
          a: [],
        },
      },
    });
  });

  /* ---------------- cross-family combination rules ---------------- */
  const COMBOS = [
    {
      id: "X-01",
      when: (S, m) =>
        S.compliance &&
        ["CRITICAL", "WARN"].includes(S.compliance.band) &&
        m.advIPStable,
      sev: "INFO",
      surface: ["slm"],
      h: (S, m) =>
        "Advised→IP held a tight " +
        Math.round(m.advIPMean - 3) +
        "–" +
        Math.round(m.advIPMean + 3) +
        "% band while capture slid — the conversion engine is intact; the leak is upstream in capture and advisory marking.",
    },
    {
      id: "X-02",
      when: (S) =>
        S.compliance &&
        ["CRITICAL", "WARN"].includes(S.compliance.band) &&
        S.compliance.trend === "WORSENING" &&
        S.conversion &&
        S.conversion.trend === "WORSENING",
      sev: "RED",
      surface: ["slm", "command"],
      h: () =>
        "Both capture AND conversion are sliding together — this is capacity/morale, not process; review SLM load and coordinator staffing before adding targets.",
    },
    {
      id: "X-03",
      when: (S) =>
        S.compliance &&
        ["OK", "EXCELLENT"].includes(S.compliance.band) &&
        S.advisory &&
        ["CRITICAL", "WARN"].includes(S.advisory.band),
      sev: "AMBER",
      surface: ["conversion"],
      h: () =>
        "Digitisation is solved; advisory marking is now the binding constraint — move coordinator focus from capture volume to marking completeness.",
    },
    {
      id: "X-04",
      when: (S) =>
        S.advisory &&
        ["OK", "EXCELLENT"].includes(S.advisory.band) &&
        S.conversion &&
        ["CRITICAL", "WARN"].includes(S.conversion.band),
      sev: "AMBER",
      surface: ["conversion", "slm"],
      h: () =>
        "Advice is logged but not converting — the funnel constraint has shifted downstream to SLM follow-through and estimates.",
    },
    {
      id: "X-05",
      when: (S) =>
        S.stale &&
        ["CRITICAL", "WARN"].includes(S.stale.band) &&
        S.estimates &&
        ["CRITICAL", "WARN"].includes(S.estimates.band),
      sev: "RED",
      surface: ["pipeline"],
      h: () =>
        "Compounding risk: pipeline is both stale and unestimated — every stale lead without a number is a silent loss; run estimates on the rescue list first.",
    },
    {
      id: "X-06",
      when: (S) =>
        S.compliance &&
        ["OK", "EXCELLENT"].includes(S.compliance.band) &&
        S.advisory &&
        ["OK", "EXCELLENT"].includes(S.advisory.band) &&
        S.conversion &&
        ["OK", "EXCELLENT"].includes(S.conversion.band),
      sev: "GOOD",
      surface: ["command"],
      h: () =>
        "Full funnel green — capture, marking and conversion all inside target. Shift the morning review from firefighting to case-mix value and payor mix.",
    },
  ];

  /* ---------------- DQ family rules (data-conflict permutations) ---------------- */
  function dqRules(d) {
    const out = [];
    if (d.overCaptureRows && d.overCaptureRows.length)
      out.push({
        ruleId: "R-CMP-02",
        severity: "DQ",
        surface: ["compliance", "slm"],
        headline:
          "Over-capture: " +
          d.overCaptureRows
            .map(
              (r) =>
                r.entity + " (" + r.captured + " vs " + r.billed + " billed)",
            )
            .join("; ") +
          " — captures without a matching bill route to recon, not into compliance.",
        detail: "",
        actions: [],
      });
    if (d.leadSourceBlank)
      out.push({
        ruleId: "R-DQ-01",
        severity: "DQ",
        surface: ["conversion"],
        headline:
          "Lead Source is 100% blank — enforce the field at capture; the widget lights up once data flows.",
        detail: "",
        actions: [],
      });
    if (!d.incentiveConfigured)
      out.push({
        ruleId: "R-SLM-06",
        severity: "INFO",
        surface: ["slm"],
        headline:
          "SLM incentive — payout model pending configuration in CarePro.",
        detail: "",
        actions: [],
      });
    return out;
  }

  /* ---------------- metrics (§2), unchanged formulas ---------------- */
  function computeMetrics(d, cfg) {
    const m = {};
    m.compliancePct = d.captured / d.billed;
    m.advisedPct = d.advisedN / pageCaptured(d);
    m.opipPct = d.hisAdmits / pageBilled(d);
    m.attributionPct = d.trackedAdmits / d.hisAdmits;
    m.undercountFactor = d.hisAdmits / Math.max(1, d.advisedN);
    m.expectedAdvLo = Math.round(pageCaptured(d) * cfg.ADVISED_NORM_LOW);
    m.expectedAdvHi = Math.round(pageCaptured(d) * cfg.ADVISED_NORM_HIGH);
    m.unmarkedLo = m.expectedAdvLo - d.advisedN;
    m.unmarkedHi = m.expectedAdvHi - d.advisedN;
    // Day 14 is stale but shares the 0–14 bucket with fresh leads: use explicit counts.
    m.olderOpenN =
      Number.isFinite(d.olderOpenN) && d.olderOpenN >= 0 ? d.olderOpenN : null;
    m.staleN = Number.isFinite(d.staleN) && d.staleN >= 0 ? d.staleN : null;
    m.staleShare =
      m.staleN != null &&
      Number.isFinite(d.pipelineOpenN) &&
      d.pipelineOpenN > 0
        ? m.staleN / d.pipelineOpenN
        : null;
    m.over1moN =
      Number.isFinite(d.over1moN) && d.over1moN >= 0 ? d.over1moN : null;
    m.estimateCoverage = d.estimateYes / d.pipelineOpenN;
    const unt = d.challenges
      .filter((x) => /no decision|not marked/i.test(x[0]))
      .reduce((a, x) => a + x[1], 0);
    m.untaggedN = unt;
    m.taggedPct = 1 - unt / d.pipelineOpenN;
    m.notMarkedN = (d.challenges.find((x) => /not marked/i.test(x[0])) || [
      undefined,
      0,
    ])[1];
    m.neverAttPct = d.neverAttN / d.neverAttTotal;
    const peak = Math.max.apply(null, d.complianceSeries);
    m.compPeak = peak;
    m.compPeakMonth = d.complianceLabels[d.complianceSeries.indexOf(peak)];
    m.compNow = d.complianceSeries.slice(-1)[0];
    m.compDropPts = peak - m.compNow;
    const adv = d.advIPSeries.slice(0, -1);
    m.advIPMean = adv.reduce((a, b) => a + b, 0) / adv.length;
    m.advIPStable = adv.every((v) => Math.abs(v - m.advIPMean) <= 5);
    m.pockets = d.pockets
      .filter(
        (p) =>
          p.avgAge >= cfg.T_STALE &&
          (p.valueL || 0) >= cfg.HIVAL_POCKET_FLOOR_L,
      )
      .sort((a, b) => b.avgAge - a.avgAge);
    m.pocketRiskL = m.pockets.reduce((a, p) => a + p.valueL, 0);
    m.pocketLeads = m.pockets.reduce((a, p) => a + p.leads, 0);
    m.advGapDepts = d.deptConv
      .filter(
        (x) =>
          x.advisedPct != null &&
          x.advisedPct < cfg.ADVISED_NORM_LOW &&
          x.captured >= cfg.MIN_DENOMINATOR,
      )
      .map((x) => ({
        dept: x.dept,
        score: x.captured * (cfg.ADVISED_NORM_LOW - x.advisedPct),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => x.dept);
    const lc = {};
    (d.lost.byDeptSample || []).forEach((x) => (lc[x] = (lc[x] || 0) + 1));
    const top = Object.entries(lc).sort((a, b) => b[1] - a[1])[0] || ["—", 0];
    m.lostTopDept = top[0];
    m.lostTopShare = top[1] / Math.max(1, (d.lost.byDeptSample || []).length);
    const eligible = (d.slmReport || [])
      .filter((r) => r.advised >= cfg.MIN_DENOMINATOR)
      .sort((a, b) => b.wonPct - a.wonPct);
    m.slmTop2 = eligible.slice(0, 2);
    m.slmBot2 = eligible.slice(-2).reverse();
    m.slmCoachRatio =
      eligible.length >= 2
        ? eligible[0].wonPct / eligible[eligible.length - 1].wonPct
        : 1;
    return m;
  }

  /* ---------------- resolver: family + data -> outcome ---------------- */
  function resolveFamily(f, d, m, cfg) {
    const denom = f.denom ? f.denom(d, m) : Infinity;
    let value;
    try {
      value = f.value(d, m, cfg);
    } catch {
      value = null;
    }
    /* DATA states */
    if (value == null || (typeof value === "number" && isNaN(value))) {
      const t = f.missingText || {
        h: "{label}: data not bound — insight suppressed until the feed connects.",
        d: "",
        a: [],
      };
      return {
        family: f.id,
        ruleId: f.ruleId,
        band: "MISSING",
        trend: "NO_HISTORY",
        data: "MISSING",
        severity: "DQ",
        headline: T(t.h, { label: f.label }),
        detail: t.d || "",
        actions: t.a || [],
        atRiskL: 0,
      };
    }
    if (denom < cfg.MIN_DENOMINATOR) {
      return {
        family: f.id,
        ruleId: f.ruleId,
        band: "SMALL_N",
        trend: "NO_HISTORY",
        data: "SMALL_N",
        severity: "INFO",
        headline:
          f.label +
          ": n=" +
          denom +
          " below MIN_DENOMINATOR(" +
          cfg.MIN_DENOMINATOR +
          ") — values shown, insight suppressed.",
        detail: "",
        actions: [],
        atRiskL: 0,
      };
    }
    const bands = f.bands(cfg);
    let band = bands[bands.length - 1];
    for (const b of bands) {
      if (b.test(value, d)) {
        band = b;
        break;
      }
    }
    const series = f.series && cfg.TREND_EPS != null ? f.series(d) : null;
    const trend = trendOf(series, f.higherIsBetter, cfg.TREND_EPS);
    const ctx = Object.assign(
      { label: f.label },
      f.ctx ? f.ctx(d, m, cfg) : {},
    );
    const cell = f.text[band.name + "_" + trend] ||
      f.text[band.name] || { h: "{label}: {band} at {value}", d: "", a: [] };
    const usedBandOnly = !f.text[band.name + "_" + trend];
    let sev = band.sev;
    if (sev === "AMBER" && trend === "WORSENING")
      sev = "RED"; /* §7 escalation */
    const headline = T(
      cell.h,
      Object.assign(
        { band: band.name, value: ctx.value || String(value) },
        ctx,
      ),
    );
    let detail = T(cell.d || "", ctx);
    if (usedBandOnly) {
      if (sev === "RED" || sev === "AMBER") detail += TREND_SUFFIX[trend];
      else if (trend === "WORSENING")
        detail += " Slipping vs last period — watch it next cycle.";
    }
    return {
      family: f.id,
      ruleId: f.ruleId,
      surface: f.surface,
      band: band.name,
      trend,
      data: "OK",
      severity: sev,
      headline,
      detail: detail.trim(),
      actions: (cell.a || []).slice(),
      atRiskL: f.atRiskL ? f.atRiskL(d, m, cfg) || 0 : 0,
      queue: !!f.queue,
    };
  }

  /* ---------------- approved-only evaluation ----------------
     Production path. A family speaks only when every threshold its bands read
     was approved by an Admin save; otherwise it stays NEUTRAL and names what is
     missing. A null input suppresses the rule and raises a data-quality line.
     D-19 fixes the stale age and D-30 the five queue items: decisions, not targets. */
  const DECIDED = { T_STALE: 14, PRIORITY_MAX_ITEMS: 5, MIN_DENOMINATOR: 1 };
  const SVC_PREFIX = "SVC_TARGET_";
  const APPROVED_TARGET_KEYS = [
    "COMPLIANCE_TARGET",
    "COMPLIANCE_RED",
    "COMPLIANCE_EXCELLENT",
    "ADVISED_NORM_LOW",
    "ADVISED_NORM_HIGH",
    "CONVM_RED",
    "CONVM_OK",
    "CONVM_EXCELLENT",
    "ATTRIB_RED",
    "ATTRIB_OK",
    "ATTRIB_EXCELLENT",
    "OPIP_BAND_LOW",
    "OPIP_BAND_HIGH",
    "STALE_RED",
    "STALE_WARN",
    "STALE_EXCELLENT",
    "EST_RED",
    "EST_WARN",
    "EST_EXCELLENT",
    "TAG_RED",
    "TAG_WARN",
    "TAG_EXCELLENT",
    "NA_RED",
    "NA_WARN",
    "NA_EXCELLENT",
    "COACH_RED",
    "COACH_WARN",
    "COACH_EVEN",
    "LOSTC_RED",
    "LOSTC_WARN",
    "ORG_WARN",
    "ORG_EXCELLENT",
    "LEAK_RED_L",
    "MISSED_RED_N",
    "ESTIMATE_SLA_H",
    "TAGGING_SLA_H",
    "ESCALATION_AGE",
    "ER_ORIGIN_DOMINANCE",
    "AVG_REALISATION_L",
    "TREND_EPS",
    "SVC_TARGET_OPP",
    "SVC_TARGET_PET",
    "SVC_TARGET_CT",
    "SVC_TARGET_MRI",
    "SVC_TARGET_PHARM",
  ];
  const isCount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const isPositive = (v) => isCount(v) && v > 0;
  const hasRows = (v) => Array.isArray(v) && v.length > 0;
  const APPROVED_INPUTS = {
    advisory: (d) => isCount(d.advisedN) && isPositive(pageCaptured(d)),
    conversion: (d) =>
      isPositive(d.advisedN) &&
      Number.isFinite(d.convPct) &&
      Number.isFinite(d.rawAdvIPLast),
    attribution: (d) => isCount(d.trackedAdmits) && isPositive(d.hisAdmits),
    opipBand: (d) =>
      Number.isFinite(d.opipWithER) ||
      (isCount(d.hisAdmits) && isPositive(pageBilled(d))),
    stale: (d) => isCount(d.staleN) && isPositive(d.pipelineOpenN),
    estimates: (d) => isCount(d.estimateYes) && isPositive(d.pipelineOpenN),
    tagging: (d) => hasRows(d.challenges) && isPositive(d.pipelineOpenN),
    neverCalled: (d) => isCount(d.neverAttN) && isPositive(d.neverAttTotal),
    recon: (d) =>
      isCount(d.reconCapNotBilled.n) &&
      isCount(d.reconCapNotBilled.valueL) &&
      isCount(d.reconBilledNotCap.n),
    coaching: (d) => hasRows(d.slmReport) && d.slmReport.length >= 2,
    lostConc: (d) => isPositive(d.lost.n) && hasRows(d.lost.byDeptSample),
    effort: (d) =>
      Number.isFinite(d.inorganicShare) && isPositive(d.neverAttTotal),
  };
  const UNUSABLE_TEXT = /NaN|undefined|Infinity|\bnull\b|\{\w+\}/;

  function approvedConfig(overrides) {
    const cfg = Object.assign({}, DECIDED),
      svc = {};
    for (const [key, value] of Object.entries(overrides || {})) {
      if (key === "SVC_TARGETS" && value && typeof value === "object") {
        for (const [name, v] of Object.entries(value))
          if (isCount(v)) svc[name] = v;
      } else if (isCount(value)) {
        if (key.startsWith(SVC_PREFIX))
          svc[key.slice(SVC_PREFIX.length)] = value;
        else cfg[key] = value;
      }
    }
    cfg.SVC_TARGETS = svc;
    return cfg;
  }
  /* Every threshold a family's bands read, found by running them against a recorder. */
  function requiredTargets(family) {
    const seen = new Set();
    const probe = new Proxy(
      {},
      {
        get(_, key) {
          if (key === "SVC_TARGETS")
            return new Proxy(
              {},
              {
                get(__, name) {
                  seen.add(SVC_PREFIX + String(name));
                  return 0;
                },
              },
            );
          if (typeof key === "string") seen.add(key);
          return 0;
        },
      },
    );
    const blank = { reconCapNotBilled: {}, reconBilledNotCap: {} };
    family.bands(probe).forEach((band) => band.test(NaN, blank));
    return [...seen];
  }
  const finiteOnly = (series) =>
    Array.isArray(series) ? series.filter(Number.isFinite) : [];
  function approvedData(data) {
    const d = Object.assign({}, data);
    d.rawAdvIPLast = Array.isArray(d.advIPSeries) ? d.advIPSeries.at(-1) : null;
    d.challenges = Array.isArray(d.challenges) ? d.challenges : [];
    d.pockets = Array.isArray(d.pockets) ? d.pockets : [];
    d.deptConv = Array.isArray(d.deptConv) ? d.deptConv : [];
    d.slmReport = Array.isArray(d.slmReport) ? d.slmReport : [];
    d.overCaptureRows = Array.isArray(d.overCaptureRows)
      ? d.overCaptureRows
      : [];
    const labels = Array.isArray(d.complianceLabels) ? d.complianceLabels : [];
    d.complianceLabels = (
      Array.isArray(d.complianceSeries) ? d.complianceSeries : []
    )
      .map((v, i) => (Number.isFinite(v) ? labels[i] : null))
      .filter((v) => v !== null);
    d.complianceSeries = finiteOnly(d.complianceSeries);
    d.advIPSeries = finiteOnly(d.advIPSeries);
    d.neverAttSeriesPct = finiteOnly(d.neverAttSeriesPct);
    d.lost = Object.assign({ byDeptSample: [] }, d.lost);
    d.lost.byDeptSample = d.lost.byDeptSample || [];
    d.reconCapNotBilled = Object.assign({}, d.reconCapNotBilled);
    d.reconBilledNotCap = Object.assign({}, d.reconBilledNotCap);
    return d;
  }
  function approvedCompliance(d, cfg, overrides) {
    const target = overrides?.COMPLIANCE_TARGET;
    const valid =
      typeof target === "number" &&
      Number.isFinite(target) &&
      target >= 0 &&
      target <= 1;
    const value =
      Number.isFinite(d.billed) &&
      d.billed > 0 &&
      Number.isFinite(d.captured) &&
      d.captured >= 0 &&
      d.captured <= d.billed
        ? d.captured / d.billed
        : null;
    if (!valid || value === null)
      return {
        state: {
          band: "UNAVAILABLE",
          data: value === null ? "MISSING" : "OK",
          missing: valid ? [] : ["COMPLIANCE_TARGET"],
        },
        value,
        rule: null,
      };
    const below = value < target;
    const critical =
      below && isCount(cfg.COMPLIANCE_RED) && value < cfg.COMPLIANCE_RED;
    const trend =
      cfg.TREND_EPS != null
        ? trendOf(
            d.complianceSeries.map((x) => x / 100),
            true,
            cfg.TREND_EPS,
          )
        : "NO_HISTORY";
    const severity = !below
      ? "OK"
      : critical || trend === "WORSENING"
        ? "RED"
        : "AMBER";
    const band = !below ? "OK" : critical ? "CRITICAL" : "WARN";
    return {
      state: { band, trend, data: "OK", missing: [] },
      value,
      rule: {
        family: "compliance",
        ruleId: "R-LDG-01/R-CMP-01",
        band,
        trend,
        severity,
        queue: true,
        headline:
          "Capture compliance " +
          fmtPct(value) +
          " vs approved target " +
          fmtPct(target),
        // Priced in compliance points, never rupees (PRD insight engine).
        detail: below
          ? fmtIN(d.billed - d.captured) +
            " of " +
            fmtIN(d.billed) +
            " OPD consultations not captured; " +
            (Math.round((target - value) * 1000) / 10).toFixed(1) +
            "% short of target."
          : "",
        actions: [
          { label: "Compliance view →", kind: "view", target: "compliance" },
        ],
      },
    };
  }
  function approvedFamily(f, d, m, cfg) {
    const required = requiredTargets(f);
    const has = (key) =>
      key.startsWith(SVC_PREFIX)
        ? isCount(cfg.SVC_TARGETS[key.slice(SVC_PREFIX.length)])
        : isCount(cfg[key]);
    const missing = required.filter((key) => !has(key));
    if (missing.length) return { state: { band: "NEUTRAL", missing } };
    const unavailable = () => ({
      state: { band: "MISSING", data: "MISSING", missing: [] },
      rule: {
        family: f.id,
        ruleId: f.ruleId,
        band: "MISSING",
        severity: "DQ",
        surface: f.surface,
        headline:
          f.label +
          ": Not available — insight suppressed until the source is available.",
        detail: "",
        actions: [],
      },
    });
    const check = APPROVED_INPUTS[f.id];
    if (check && !check(d)) return unavailable();
    const read = new Set();
    const tracked = new Proxy(cfg, {
      get(target, key) {
        if (typeof key === "string" && !(key in target)) read.add(key);
        return target[key];
      },
    });
    let r;
    try {
      r = resolveFamily(f, d, m, tracked);
    } catch {
      return unavailable();
    }
    if (r.band === "MISSING" || r.band === "SMALL_N") return unavailable();
    if (UNUSABLE_TEXT.test(r.headline + " " + r.detail))
      return read.size
        ? { state: { band: "NEUTRAL", missing: [...read] } }
        : unavailable();
    r.atRiskL = Number.isFinite(r.atRiskL) ? r.atRiskL : 0;
    // Pockets are a separate feed: without them the stale copy would state "0 pockets".
    if (f.id === "stale" && !m.pockets.length) {
      r.headline = fmtPct(m.staleShare) + " of pipeline is stale";
      r.detail =
        fmtIN(m.staleN) +
        " of " +
        fmtIN(d.pipelineOpenN) +
        " open leads are aged " +
        cfg.T_STALE +
        " days or more" +
        (m.over1moN == null
          ? "."
          : ", " + fmtIN(m.over1moN) + " over 30 days.");
    }
    return {
      state: { band: r.band, trend: r.trend, data: r.data, missing: [] },
      rule: r,
    };
  }
  function evaluateApproved(data, overrides) {
    const cfg = approvedConfig(overrides);
    const d = approvedData(data);
    const m = computeMetrics(d, cfg);
    if (d.advIPSeries.length < 2) m.advIPStable = false;
    const compliance = approvedCompliance(d, cfg, overrides);
    m.compliancePct = compliance.value;
    const states = { compliance: compliance.state };
    const fired = compliance.rule ? [compliance.rule] : [];
    for (const f of FAMILIES) {
      if (f.id === "compliance") continue;
      const out = approvedFamily(f, d, m, cfg);
      states[f.id] = out.state;
      if (out.rule) fired.push(out.rule);
    }
    COMBOS.forEach((x) => {
      if (!x.when(states, m, d)) return;
      const headline = x.h(states, m, d);
      if (UNUSABLE_TEXT.test(headline)) return;
      fired.push({
        ruleId: x.id,
        family: "combo",
        severity: x.sev,
        surface: x.surface,
        headline,
        detail: "",
        actions: [],
        band: "COMBO",
      });
    });
    const byFamily = {};
    fired
      .filter((f) => ["RED", "AMBER"].includes(f.severity) && f.queue)
      .forEach((f) => {
        f.score = +(
          SEV_W[f.severity] *
          Math.log10((f.atRiskL || 0) * 100000 + 1) *
          TREND_F[f.trend || "FLAT"]
        ).toFixed(2);
        byFamily[f.family] = f;
      });
    // Severity first: compliance carries no rupee risk, so scores alone would bury it.
    const priorities = Object.values(byFamily)
      .sort(
        (a, b) => SEV_W[b.severity] - SEV_W[a.severity] || b.score - a.score,
      )
      .slice(0, cfg.PRIORITY_MAX_ITEMS);
    return {
      config: overrides,
      metrics: m,
      states,
      fired,
      priorities,
      confirmations: [],
      suppressed: [],
      version: "approved-targets",
    };
  }

  /* ---------------- evaluate (§5,§7) ---------------- */
  function evaluate(data, overrides, prevStates) {
    // Production evaluation must never inherit illustrative defaults.
    if (overrides?.approvedOnly === true)
      return evaluateApproved(data, overrides);
    const cfg = Object.assign({}, DEFAULT_CONFIG, overrides || {});
    const m = computeMetrics(data, cfg);
    const states = {},
      fired = [],
      confirmations = [],
      suppressed = [];
    for (const f of FAMILIES) {
      const r = resolveFamily(f, data, m, cfg);
      states[f.id] = { band: r.band, trend: r.trend, data: r.data };
      if (
        prevStates &&
        prevStates[f.id] &&
        ["CRITICAL", "WARN"].includes(prevStates[f.id].band) &&
        [
          "OK",
          "EXCELLENT",
          "CLEAN",
          "WITHIN",
          "ABOVE_BAND",
          "EVEN",
          "DIFFUSE",
        ].includes(r.band)
      ) {
        confirmations.push({
          family: f.id,
          severity: "GOOD",
          headline:
            f.label +
            " back inside target — " +
            r.headline.split(" — ")[0] +
            ". (one-time confirmation)",
        });
      }
      if (r.data !== "OK") {
        (r.severity === "DQ" ? fired : suppressed).push(r);
        if (r.severity !== "DQ") continue;
        else continue;
      }
      if (
        ["OK", "GOOD"].includes(r.severity) &&
        !["EXCELLENT", "CLEAN", "EVEN", "ABOVE_BAND"].includes(r.band)
      ) {
        /* quiet-positive: keep in fired (INFO surfaces may render), never in queue */
        r.severity = r.severity === "GOOD" ? "GOOD" : "OK";
      }
      fired.push(r);
    }
    COMBOS.forEach((x) => {
      if (x.when(states, m, data))
        fired.push({
          ruleId: x.id,
          family: "combo",
          severity: x.sev,
          surface: x.surface,
          headline: x.h(states, m, data),
          detail: "",
          actions: [],
          atRiskL: 0,
          band: "COMBO",
          trend: "—",
        });
    });
    dqRules(data).forEach((r) => fired.push(r));
    /* queue */
    const cand = fired.filter(
      (f) => ["RED", "AMBER"].includes(f.severity) && f.queue,
    );
    const byFam = {};
    cand.forEach((f) => {
      f.score = +(
        SEV_W[f.severity] *
        Math.log10((f.atRiskL || 0) * 100000 + 1) *
        TREND_F[f.trend || "FLAT"]
      ).toFixed(2);
      if (!byFam[f.family] || byFam[f.family].score < f.score)
        byFam[f.family] = f;
    });
    const priorities = Object.values(byFam)
      .sort((a, b) => b.score - a.score)
      .slice(0, cfg.PRIORITY_MAX_ITEMS);
    return {
      config: cfg,
      metrics: m,
      states,
      fired,
      confirmations,
      suppressed,
      priorities,
      version: "2.0",
    };
  }

  /* ---------------- exhaustiveness proof ---------------- */
  function validateCoverage() {
    const cfg = DEFAULT_CONFIG,
      gaps = [];
    let cells = 0;
    for (const f of FAMILIES) {
      const bands = f
        .bands(cfg)
        .map((b) => b.name)
        .concat(["MISSING", "SMALL_N"]);
      for (const b of bands)
        for (const t of TRENDS) {
          cells++;
          if (b === "MISSING" || b === "SMALL_N")
            continue; /* globally handled */
          const cell = f.text[b + "_" + t] || f.text[b];
          if (!cell || !cell.h) gaps.push(f.id + "." + b + "." + t);
        }
    }
    return { families: FAMILIES.length, combos: COMBOS.length, cells, gaps };
  }

  /* ---------------- markdown outcome matrix (all permutations) ---------------- */
  function outcomeMatrix() {
    const cfg = DEFAULT_CONFIG;
    let md = "# OCTA Rule Engine v2.0 — Outcome Matrix (auto-generated)\n\n";
    md +=
      "Every band × trend cell for every family, with the exact template text and actions.\n";
    md +=
      "Trend behaviour: a dedicated `BAND_TREND` template overrides; otherwise the band template renders and, for RED/AMBER, the trend suffix is appended:\n";
    md +=
      "- WORSENING → “" +
      TREND_SUFFIX.WORSENING.trim() +
      "” (and AMBER escalates to RED)\n- IMPROVING → “" +
      TREND_SUFFIX.IMPROVING.trim() +
      "”\n- FLAT / NO_HISTORY → no suffix\n\n";
    md +=
      "Global data-state outcomes (all families):\n- MISSING → DQ: “{label}: data not bound — insight suppressed until the feed connects.” (service families use their bind-note)\n- SMALL_N → INFO: “{label}: n={denom} below MIN_DENOMINATOR(" +
      cfg.MIN_DENOMINATOR +
      ") — values shown, insight suppressed.”\n\n";
    for (const f of FAMILIES) {
      md +=
        "## " +
        f.id +
        " — " +
        f.label +
        "  \nRule: `" +
        f.ruleId +
        "` · surfaces: " +
        f.surface.join(", ") +
        " · queue-eligible: " +
        !!f.queue +
        "\n\n";
      md +=
        "| Band | Severity | Headline template | Detail template | Actions |\n|---|---|---|---|---|\n";
      for (const b of f.bands(cfg)) {
        const c = f.text[b.name] || {
          h: "(fallback) {label}: {band} at {value}",
          d: "",
          a: [],
        };
        md +=
          "| " +
          b.name +
          " | " +
          b.sev +
          " | " +
          String(c.h).replace(/\|/g, "/") +
          " | " +
          String(c.d || "—").replace(/\|/g, "/") +
          " | " +
          ((c.a || []).map((a) => a.label).join("; ") || "—") +
          " |\n";
        for (const t of TRENDS) {
          const o = f.text[b.name + "_" + t];
          if (o)
            md +=
              "| " +
              b.name +
              " × " +
              t +
              " | " +
              (b.sev === "AMBER" && t === "WORSENING"
                ? "RED (escalated)"
                : b.sev) +
              " | " +
              o.h.replace(/\|/g, "/") +
              " | " +
              String(o.d || "—").replace(/\|/g, "/") +
              " | " +
              ((o.a || []).map((a) => a.label).join("; ") || "—") +
              " |\n";
        }
      }
      if (f.missingText)
        md +=
          "| MISSING | DQ | " +
          f.missingText.h +
          " | " +
          (f.missingText.d || "—") +
          " | — |\n";
      md += "\n";
    }
    md +=
      "## Cross-family combination rules\n\n| ID | Fires when | Severity | Text |\n|---|---|---|---|\n";
    const desc = {
      "X-01": "capture ∈ {CRITICAL,WARN} AND Advised→IP stable ±5 pts",
      "X-02": "capture ∈ {CRITICAL,WARN} AND conversion trend WORSENING",
      "X-03": "capture ∈ {OK,EXCELLENT} AND advisory ∈ {CRITICAL,WARN}",
      "X-04": "advisory ∈ {OK,EXCELLENT} AND conversion ∈ {CRITICAL,WARN}",
      "X-05": "stale ∈ {CRITICAL,WARN} AND estimates ∈ {CRITICAL,WARN}",
      "X-06": "capture, advisory, conversion all ∈ {OK,EXCELLENT}",
    };
    COMBOS.forEach((x) => {
      md +=
        "| " +
        x.id +
        " | " +
        desc[x.id] +
        " | " +
        x.sev +
        " | " +
        x.h({}, { advIPMean: 72 }).replace(/\|/g, "/") +
        " |\n";
    });
    md +=
      "\n## Confirmations (state transitions)\nAny family moving from {CRITICAL,WARN} → healthy band emits a one-time GOOD confirmation: “{label} back inside target — {headline stub}. (one-time confirmation)”. Requires prevStates from the previous evaluation.\n";
    md +=
      "\n## Data-quality standing rules\n- R-CMP-02 over-capture (captured > billed at any entity) → DQ, routes excess to recon.\n- R-DQ-01 lead source ≥90% blank → DQ, suppresses source insights.\n- R-SLM-06 incentive unconfigured → INFO placeholder.\n";
    return md;
  }

  /* ---------------- adapter (unchanged contract + services) ---------------- */
  function fromDashboardDB(DB) {
    const c = DB.conversion.cards;
    const naRows = (DB.slm.callDrill || []).filter(
      (r) => r[6] === "Never Attempted",
    );
    return {
      window: DB.meta?.window?.label ?? null,
      billed: c.billed,
      captured: c.captured,
      advisedN: c.advised,
      trackedAdmits: c.admitted,
      hisAdmits: c.hisAdm,
      convPct: c.convPct / 100,
      opipWithER: DB.slm.monthly.opipER.slice(-1)[0] / 100,
      pipelineOpenN: DB.pipeline.vol,
      olderOpenN: DB.pipeline.olderOpen ?? null,
      pipelineValueL: DB.pipeline.valueLacs,
      pipelineWindowN: c.pipeline,
      ageBuckets: DB.pipeline.ageBuckets,
      staleN: DB.pipeline.stale?.count ?? null,
      over1moN: DB.pipeline.stale?.over1mo ?? null,
      estimateYes: DB.pipeline.estimate.yes,
      challenges: DB.pipeline.challenges,
      pockets: DB.pipeline.slmRows.map((r) => ({
        slm: r[0],
        dept: r[1],
        doctor: r[2],
        leads: r[3],
        valueL: r[5],
        avgAge: r[7],
      })),
      deptConv: DB.conversion.depts.map((d) => ({
        dept: d[0],
        billed: d[1],
        captured: d[5],
        advisedN: d[7],
        advisedPct: d[8] == null ? null : d[8] / 100,
      })),
      reconCapNotBilled: {
        n: 148,
        valueL: DB.compliance.recon.capNotBilled.leak / 100000,
      },
      reconBilledNotCap: { n: DB.compliance.recon.billedNotCap.vol },
      overCaptureRows: DB.compliance.depts
        .filter((d) => d[2] > d[1])
        .map((d) => ({ entity: d[0], billed: d[1], captured: d[2] })),
      complianceSeries: DB.compliance.trend.capture,
      complianceLabels: DB.compliance.trend.labels,
      advIPSeries: DB.slm.monthly.advIP,
      lost: {
        n: DB.conversion.leadLost.vol,
        valueL: DB.conversion.leadLost.valueLacs,
        byDeptSample: DB.conversion.leadLost.rows.map((r) => r[3]),
      },
      moveHospitalN: DB.conversion.moveHospital.vol,
      slmReport: DB.slm.report.map((r) => ({
        name: r[0],
        advised: r[2],
        wonPct: r[4],
      })),
      inorganicShare: 0.91,
      fuPerConv: DB.slm.converted.fuPerConv,
      neverAttSeriesPct: DB.slm.callCoverage.naPct,
      neverAttN: 61,
      neverAttTotal: DB.slm.cards.advised,
      neverAttERShare: naRows.length
        ? naRows.filter(
            (r) => /Emergency/i.test(r[3]) || /Emergency/i.test(r[4]),
          ).length / naRows.length
        : 0,
      leadSourceBlank: !!DB.conversion.leadSourceBlank,
      services: null /* null per-service until feeds bind -> MISSING state */,
      incentiveConfigured: false,
    };
  }

  /* ================= v2.1 GROUP LAYER (multi-unit, CEO view) ================= */
  const BAND_PTS = {
    CRITICAL: 15,
    WARN: 45,
    BELOW_BAND: 45,
    LOW_END: 65,
    OK: 75,
    DIFFUSE: 80,
    WITHIN: 80,
    EVEN: 90,
    EXCELLENT: 95,
    CLEAN: 95,
    ABOVE_BAND: 95,
  };
  const SCORE_W = {
    compliance: 0.25,
    advisory: 0.2,
    conversion: 0.15,
    opipBand: 0.15,
    stale: 0.1,
    estimates: 0.075,
    tagging: 0.075,
  };

  function healthScore(states) {
    let s = 0,
      w = 0;
    for (const fam in SCORE_W) {
      const st = states[fam];
      if (!st || BAND_PTS[st.band] == null) continue;
      let pts = BAND_PTS[st.band];
      if (st.trend === "WORSENING") pts -= 5;
      if (st.trend === "IMPROVING") pts += 5;
      s += SCORE_W[fam] * Math.max(0, Math.min(100, pts));
      w += SCORE_W[fam];
    }
    return w ? Math.round(s / w) : null;
  }

  const GROUP_RULES = [
    {
      id: "G-01",
      sev: "RED",
      when: (U, A, c) =>
        U.filter((u) => u.metrics.compliancePct < c.COMPLIANCE_TARGET).length >=
        3,
      atRiskL: (U, A, c) =>
        U.filter((u) => u.metrics.compliancePct < c.COMPLIANCE_TARGET).reduce(
          (a, u) => a + (u.data.billed - u.data.captured),
          0,
        ) *
        c.AVG_REALISATION_L *
        c.OPIP_BAND_LOW,
      text: (U, A, c) => {
        const n = U.filter(
          (u) => u.metrics.compliancePct < c.COMPLIANCE_TARGET,
        );
        return {
          h:
            n.length +
            " of " +
            U.length +
            " units below the " +
            fmtPct(c.COMPLIANCE_TARGET) +
            " capture floor — run capture as a group programme, not " +
            U.length +
            " local fires",
          d:
            "Standardise coordinator rostering + OCTA training across: " +
            n.map((u) => u.name).join(", ") +
            ". Group-level gap: " +
            fmtIN(
              n.reduce((a, u) => a + (u.data.billed - u.data.captured), 0),
            ) +
            " OPDs never digitised this window.",
        };
      },
    },
    {
      id: "G-02",
      sev: "AMBER",
      when: (U) => {
        const c = U.map((u) => u.metrics.compliancePct);
        return Math.max.apply(null, c) - Math.min.apply(null, c) >= 0.2;
      },
      atRiskL: (U, A, c) => {
        const worst = U.slice().sort(
          (a, b) => a.metrics.compliancePct - b.metrics.compliancePct,
        )[0];
        return (
          (worst.data.billed - worst.data.captured) *
          c.AVG_REALISATION_L *
          c.OPIP_BAND_LOW
        );
      },
      text: (U) => {
        const s = U.slice().sort(
          (a, b) => b.metrics.compliancePct - a.metrics.compliancePct,
        );
        const best = s[0],
          worst = s[s.length - 1];
        return {
          h:
            "Replicate " +
            best.name +
            "'s capture playbook at " +
            worst.name +
            " — " +
            Math.round(
              (best.metrics.compliancePct - worst.metrics.compliancePct) * 100,
            ) +
            " pt spread on the same product",
          d:
            best.name +
            " runs " +
            fmtPct(best.metrics.compliancePct) +
            " vs " +
            worst.name +
            "'s " +
            fmtPct(worst.metrics.compliancePct) +
            ". Send " +
            worst.name +
            "'s coordinators for a two-day immersion; the gap is process, not market.",
        };
      },
    },
    {
      id: "G-03",
      sev: "RED",
      when: (U, A) => A.groupStaleRiskL >= 100,
      atRiskL: (U, A) => A.groupStaleRiskL,
      text: (U, A) => {
        const top = U.slice()
          .sort(
            (a, b) =>
              (b.metrics.pocketRiskL || 0) - (a.metrics.pocketRiskL || 0),
          )
          .slice(0, 3);
        return {
          h:
            fmtL(A.groupStaleRiskL) +
            " of surgical pipeline sitting stale (> group escalation age) across units",
          d:
            "Largest pockets: " +
            top
              .map((u) => u.name + " " + fmtL(u.metrics.pocketRiskL || 0))
              .join(" · ") +
            ". Mandate the 14-day escalation norm group-wide.",
        };
      },
    },
    {
      id: "G-04",
      sev: "AMBER",
      when: (U, A, c) =>
        U.filter((u) => u.metrics.advisedPct < c.ADVISED_NORM_LOW).length >
        U.length / 2,
      atRiskL: (U, A, c) =>
        U.reduce((a, u) => a + Math.max(0, u.metrics.unmarkedLo || 0), 0) *
        c.AVG_REALISATION_L *
        0.25,
      text: (U, A, c) => {
        const n = U.filter(
          (u) => u.metrics.advisedPct < c.ADVISED_NORM_LOW,
        ).length;
        return {
          h:
            "Advisory marking below the " +
            fmtPct(c.ADVISED_NORM_LOW) +
            "–" +
            fmtPct(c.ADVISED_NORM_HIGH) +
            " norm at " +
            n +
            " of " +
            U.length +
            " units — a group CRM-adoption issue",
          d: "The undercount proof (admits > marked advice) holds at every flagged unit; fix is training + a mandatory marking field, rolled out once.",
        };
      },
    },
    {
      id: "G-05",
      sev: "GOOD",
      when: (U) => U.filter((u) => u.score >= 80).length >= 2,
      text: (U) => {
        const g = U.filter((u) => u.score >= 80).sort(
          (a, b) => b.score - a.score,
        );
        return {
          h:
            g
              .slice(0, 2)
              .map((u) => u.name)
              .join(" & ") +
            " running green across the funnel — invite their unit heads to present at the monthly ops council",
          d: "Codify their coordinator rosters, marking SOP and SLM cadence as the group playbook.",
        };
      },
    },
  ];

  function evaluateGroup(units, overrides) {
    // Approval of targets never approves the composite score (U13 stays undecided)
    // or the group heuristics that have no approved threshold.
    if (
      overrides?.approvedOnly === true ||
      units.some((u) => u.cfg?.approvedOnly === true)
    ) {
      const cfg =
        overrides?.approvedOnly === true
          ? Object.assign({}, overrides)
          : { approvedOnly: true, COMPLIANCE_TARGET: null };
      const U = units.map((u) => {
        // A unit's own approved set wins; an explicit null never inherits a sibling.
        const unitCfg =
          u.cfg?.approvedOnly === true
            ? u.cfg
            : Object.assign(
                {},
                cfg,
                u.cfg?.COMPLIANCE_TARGET === null
                  ? { COMPLIANCE_TARGET: null }
                  : {},
              );
        const out = evaluate(u.data, unitCfg);
        return {
          name: u.name,
          live: !!u.live,
          data: u.data,
          cfg: unitCfg,
          out,
          metrics: out.metrics,
          states: out.states,
          score: null,
          redN: out.priorities.filter((p) => p.severity === "RED").length,
          amberN: out.priorities.filter((p) => p.severity === "AMBER").length,
        };
      });
      const groupFired = [];
      const everyUnit = (key) =>
        U.length > 0 && U.every((u) => isCount(u.cfg[key]));
      // Each unit is compared with its own approved target, so heterogeneous
      // targets never pool; the headline names a floor only when they agree.
      const floors = new Set(U.map((u) => u.cfg.COMPLIANCE_TARGET));
      if (everyUnit("COMPLIANCE_TARGET")) {
        const below = U.filter(
          (u) =>
            u.metrics.compliancePct !== null &&
            u.metrics.compliancePct < u.cfg.COMPLIANCE_TARGET,
        );
        if (below.length >= 3)
          groupFired.push({
            ruleId: "G-01",
            family: "group-G-01",
            unit: "GROUP",
            severity: "RED",
            headline:
              below.length +
              " of " +
              U.length +
              " units below their approved capture target" +
              (floors.size === 1
                ? " of " + fmtPct(U[0].cfg.COMPLIANCE_TARGET)
                : "") +
              " — run capture as a group programme",
            detail:
              "Below target: " +
              below.map((u) => u.name).join(", ") +
              ". " +
              fmtIN(
                below.reduce(
                  (a, u) => a + (u.data.billed - u.data.captured),
                  0,
                ),
              ) +
              " OPD consultations not captured this window.",
            actions: [],
          });
      }
      if (everyUnit("ADVISED_NORM_LOW")) {
        const low = U.filter(
          (u) =>
            Number.isFinite(u.metrics.advisedPct) &&
            u.metrics.advisedPct < u.cfg.ADVISED_NORM_LOW,
        );
        if (low.length > U.length / 2)
          groupFired.push({
            ruleId: "G-04",
            family: "group-G-04",
            unit: "GROUP",
            severity: "AMBER",
            headline:
              "Advised % below the approved norm at " +
              low.length +
              " of " +
              U.length +
              " units",
            detail: "Below norm: " + low.map((u) => u.name).join(", ") + ".",
            actions: [],
          });
      }
      const unitItems = U.flatMap((u) =>
        u.out.priorities
          .slice(0, 2)
          .map((p) => Object.assign({ unit: u.name, live: u.live }, p)),
      );
      const priorities = [...groupFired, ...unitItems]
        .sort((a, b) => SEV_W[b.severity] - SEV_W[a.severity])
        .slice(0, DECIDED.PRIORITY_MAX_ITEMS);
      return {
        config: cfg,
        units: U,
        aggregates: {},
        groupFired,
        priorities,
        version: "approved-targets",
      };
    }
    const cfg = Object.assign({}, DEFAULT_CONFIG, overrides || {});
    const U = units.map((u) => {
      const out = evaluate(u.data, Object.assign({}, overrides, u.cfg || {}));
      return {
        name: u.name,
        live: !!u.live,
        data: u.data,
        out,
        metrics: out.metrics,
        states: out.states,
        score: healthScore(out.states),
        redN: out.fired.filter((f) => f.severity === "RED").length,
        amberN: out.fired.filter((f) => f.severity === "AMBER").length,
      };
    });
    const A = {
      units: U.length,
      billed: U.reduce((a, u) => a + u.data.billed, 0),
      captured: U.reduce((a, u) => a + u.data.captured, 0),
      pageBilled: U.reduce((a, u) => a + pageBilled(u.data), 0),
      pageCaptured: U.reduce((a, u) => a + pageCaptured(u.data), 0),
      advisedN: U.reduce((a, u) => a + u.data.advisedN, 0),
      hisAdmits: U.reduce((a, u) => a + u.data.hisAdmits, 0),
      pipelineValueL: U.reduce((a, u) => a + u.data.pipelineValueL, 0),
      pipelineOpenN: U.reduce((a, u) => a + u.data.pipelineOpenN, 0),
      olderOpenN:
        U.length && U.every((u) => u.metrics.olderOpenN != null)
          ? U.reduce((a, u) => a + u.metrics.olderOpenN, 0)
          : null,
      staleN:
        U.length && U.every((u) => u.metrics.staleN != null)
          ? U.reduce((a, u) => a + u.metrics.staleN, 0)
          : null,
      leakL: U.reduce((a, u) => a + u.data.reconCapNotBilled.valueL, 0),
      missedN: U.reduce((a, u) => a + u.data.reconBilledNotCap.n, 0),
      lostValueL: U.reduce((a, u) => a + (u.data.lost.valueL || 0), 0),
      groupStaleRiskL: U.reduce((a, u) => a + (u.metrics.pocketRiskL || 0), 0),
    };
    A.compliancePct = A.captured / A.billed;
    A.advisedPct = A.advisedN / A.pageCaptured;
    A.opipPct = A.hisAdmits / A.pageBilled;
    A.staleShare =
      A.staleN != null &&
      U.every((u) => Number.isFinite(u.data.pipelineOpenN)) &&
      A.pipelineOpenN > 0
        ? A.staleN / A.pipelineOpenN
        : null;
    const groupFired = [];
    GROUP_RULES.forEach((g) => {
      if (g.when(U, A, cfg)) {
        const t = g.text(U, A, cfg);
        groupFired.push({
          ruleId: g.id,
          unit: "GROUP",
          severity: g.sev,
          headline: t.h,
          detail: t.d || "",
          atRiskL: g.atRiskL ? g.atRiskL(U, A, cfg) : 0,
          actions: [],
          family: "group-" + g.id,
        });
      }
    });
    /* group queue: per-unit priorities (≤2/unit) + group rules, ranked together */
    let cand = [];
    U.forEach((u) =>
      u.out.priorities
        .slice(0, 2)
        .forEach((p) =>
          cand.push(Object.assign({ unit: u.name, live: u.live }, p)),
        ),
    );
    groupFired
      .filter((g) => ["RED", "AMBER"].includes(g.severity))
      .forEach((g) => {
        g.score = +(
          SEV_W[g.severity] *
          Math.log10((g.atRiskL || 0) * 100000 + 1) *
          1.1
        ).toFixed(2);
        cand.push(g);
      });
    const priorities = cand
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(6, cfg.PRIORITY_MAX_ITEMS + 1));
    return {
      config: cfg,
      units: U,
      aggregates: A,
      groupFired,
      priorities,
      version: "2.1",
    };
  }

  const API = {
    evaluate,
    evaluateGroup,
    healthScore,
    computeMetrics,
    APPROVED_TARGET_KEYS,
    fromDashboardDB,
    FAMILIES,
    COMBOS,
    GROUP_RULES,
    DEFAULT_CONFIG,
    validateCoverage,
    outcomeMatrix,
    format: { fmtIN, fmtPct, fmtL },
    version: "2.1",
  };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.OCTARules = API;

  /* ---------------- CLI: coverage proof + scenario sweep ---------------- */
  if (
    typeof require !== "undefined" &&
    typeof module !== "undefined" &&
    require.main === module
  ) {
    const cov = validateCoverage();
    console.log(
      "=== COVERAGE: " +
        cov.families +
        " families + " +
        cov.combos +
        " combo rules · " +
        cov.cells +
        " (band×trend[+data]) cells enumerated · gaps: " +
        cov.gaps.length +
        " ===",
    );
    if (cov.gaps.length) {
      console.log("GAPS:", cov.gaps.join(", "));
      process.exit(1);
    }
    const DBfix = require("./engine-fixture.json");
    const base = fromDashboardDB(DBfix);
    const scen = {
      "CURRENT (Hitech, 1–4 Jul)": base,
      "ALL-HEALTHY (synthetic)": Object.assign({}, base, {
        captured: 2830,
        advisedN: 265,
        trackedAdmits: 120,
        hisAdmits: 140,
        convPct: 0.45,
        estimateYes: 250,
        challenges: [
          ["Surgery date set", 200],
          ["Awaiting TPA approvals", 80],
          ["Not marked", 10],
          ["No decision yet", 30],
          ["Under MM", 38],
        ],
        ageBuckets: [
          ["0–14 days", 330],
          ["15–30 days", 20],
          ["31–60 days", 8],
          ["61–89 days", 0],
        ],
        staleN: 28,
        over1moN: 8,
        pockets: [],
        reconCapNotBilled: { n: 0, valueL: 0 },
        reconBilledNotCap: { n: 0 },
        overCaptureRows: [],
        leadSourceBlank: false,
        complianceSeries: [90, 92, 93, 94, 95, 95, 96, 96],
        inorganicShare: 0.9,
        neverAttN: 8,
        slmReport: base.slmReport.map((r) => ({
          name: r.name,
          advised: r.advised,
          wonPct: 60 + Math.random() * 5,
        })),
      }),
      "MIXED-IMPROVING (synthetic)": Object.assign({}, base, {
        complianceSeries: [95, 90, 80, 70, 66, 68, 70, 74],
        neverAttSeriesPct: [37, 21, 14, 11, 9],
        neverAttN: 38,
      }),
    };
    for (const name in scen) {
      const out = evaluate(scen[name]);
      console.log("\n===== SCENARIO: " + name + " — priorities =====");
      if (!out.priorities.length)
        console.log("  (queue empty — no RED/AMBER queue-eligible rules)");
      out.priorities.forEach((p, i) =>
        console.log(
          "  " +
            (i + 1) +
            ". [" +
            p.severity +
            "/" +
            p.band +
            "/" +
            p.trend +
            "] " +
            p.headline,
        ),
      );
      const combos = out.fired.filter((f) => f.family === "combo");
      if (combos.length)
        console.log(
          "  combos: " +
            combos
              .map(
                (x) =>
                  x.ruleId +
                  " [" +
                  x.severity +
                  "] " +
                  x.headline.slice(0, 70) +
                  "…",
              )
              .join("\n          "),
        );
      const goods = out.fired.filter((f) =>
        ["GOOD", "OK"].includes(f.severity),
      ).length;
      console.log(
        "  fired total: " +
          out.fired.length +
          " (positive/quiet: " +
          goods +
          ")",
      );
    }
    /* state-transition confirmation demo */
    const prev = { compliance: { band: "WARN" } };
    const conf = evaluate(
      scen["ALL-HEALTHY (synthetic)"],
      null,
      prev,
    ).confirmations;
    console.log("\n===== CONFIRMATION on WARN→OK transition =====");
    conf.forEach((x) => console.log("  [GOOD] " + x.headline));
    if (process.argv.includes("--matrix"))
      require("fs").writeFileSync(
        "OCTA-Rule-Outcome-Matrix.md",
        outcomeMatrix(),
      );
  }
})(typeof self !== "undefined" ? self : this);
