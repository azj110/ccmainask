# OCTA v21 — Data Contract & Minimal-Surgery Plan

Source: `C:/Users/shubh/Downloads/command center/OCTA-Command-Center-Dashboard__v21.html`
(968,725 bytes, 6,323 lines). Read-only analysis; offsets were checked with Python and the data shapes were dumped by running scripts 2 and 3 headless in Node (`fromDashboardDB` → `evaluate` gives 23 fired rules and 5 priorities, so the engine runs on the current DB).
Notation: **L** = 1-based line, **B** = UTF-8 byte offset of the declaration.

## 0. File anatomy

| Block       | Lines      | Byte start | Bytes   | Content                                                                                             |
| ----------- | ---------- | ---------- | ------- | --------------------------------------------------------------------------------------------------- |
| script #1   | L7–23      | 199        | 205,190 | Chart.js 4.4.1 (inlined)                                                                            |
| style       | —          | 205,399    | 295,784 | CSS (incl. base64 fonts)                                                                            |
| body markup | —          | ~501K      | ~5.6K   | masthead, `#persona`, tabs, `#gfilters`, 10 empty `<section class="view" id="view-*">`, modal shell |
| script #2   | L1104–1750 | 506,853    | 51,192  | **OCTARules v2.1** IIFE → `window.OCTARules`                                                        |
| script #3   | L1751–6072 | 558,055    | 395,607 | **DATA LAYER + RENDER LAYER + boot**                                                                |
| script #4   | L6102–6320 | 956,783    | 11,915  | **v21 patch layer**: roles/sign-in, doctor page, `go()` wrapper                                     |

The app-specific JS is about 460 KB. Only about 100 KB of it is data literals; the rest is render code. The file is 0.97 MB, not 80 KB, so it is just under a 1 MB per-asset cap. Raise the cap or split the file (see §7).

The KPI arrays at ~597K/825K/931K are `OWNER_KPIS` (B598086), `EXC_KPIS` (B826728) and `CMD_KPIS` (B932885). There is **no global `Metrics` object**. Per-unit metrics come from `OCTARules.evaluate(...).metrics` (built by `computeMetrics`, B536645). The ~864K region is `renderCluster` (B864055), which reads `u.metrics`.

---

## 1. In-memory data model (every data-bearing global)

### 1a. The core: `DB` (L1761, B558729, ~18.6 KB, static literal, single unit: Hitech City, 1–4 Jul 2026)

```ts
type Row<T extends any[]> = T;              // positional arrays throughout
const DB: {
  compliance: {
    billed: number; captured: number; rate: number;               // 2941, 1969, 67
    depts: Row<[dept:string, billed:number, captured:number]>[];   // 32 rows
    coordinators: Row<[coord:string, dept:string, doctor:string, billed:number, captured:number]>[]; // 11
    coordTotal: {billed:number; captured:number; rate:number};
    emrOctaSplit: {octa:number; emr:number};
    deptDoctors: Record<dept, Row<[doctor:string, billed:number, captured:number]>[]>; // 15 depts / 42 doctors
    trend: {labels:string[8]; capture:number[8]};                  // "Nov 25".."May 26","MTD Jul"
    recon: {
      capNotBilled: {vol:number; leak:number /*₹*/; rows: Row<[date:string, uhid:string, patient:string]>[]};  // vol 148, rows 11
      billedNotCap: {vol:number; rows: Row<[date, uhid, patient, doctor, dept]>[]};                          // vol 1109, rows 13
    };
  };
  conversion: {
    cards: {billed, captured, capPct, advised, advPct, admitted, convPct, pipeline, hisAdm, opip, revenue: number};
    opdRevenueL: number; pipelineValueL: number;
    attribution: {tracked:number; his:number; pct:number};
    depts: Row<[dept, billed, admittedHIS, opipPct, revL|null, captured, compPct, advised, advPct,
                admFromAdv, convPct, lost|null, lostPct|null, pipe|null, pipePct|null, pipeValL|null]>[]; // 19 × 16
    cardiologyDoctors: Row<[doctor, billed, admHIS|null, opip|null, captured, comp, advised, advPct, adm|null, conv|null]>[]; // 14
    leadLost: {vol:number; pct:number; valueLacs:number; window:string;
               reasons: Row<[reason:string, n:number]>[];          // 12
               rows: Row<[date, uhid, patient, dept]>[]};          // 10 sample rows vs vol 136
    moveHospital: {vol:number; rows: Row<[date, uhid, patient, dept]>[]}; // 7
    leadSourceBlank: boolean;
    trend: {labels:string[8]; advIP:number[8]; opipER:number[8]; opipNoER:number[8]};
  };
  pipeline: {                                                       // "snapshot as of 4 Jul"
    vol:number; valueLacs:number; avgAge:number; window:string;
    ageBuckets: Row<[label:'0 day'|'1 day'|'2–7 days'|'8–14 days'|'14 d – 1 mo'|'> 1 month', n:number]>[]; // 6
    stale: {count, pct, over1mo: number}; estimate: {yes:number; no:number};
    challenges: Row<[challenge:string, n:number]>[];                // 9
    slmRows: Row<[slm, dept, doctor, vol, volPct, valL|null, valPct|null, avgAge]>[]; // 13
    slmTotal: {vol, valLacs, avgAge: number};
    fullDetail: Row<[date, uhid, patient, slm, dept, doctor, payor, ageDays:number, estimateGiven:'Yes'|'No', challenge]>[]; // 18 (vs vol 358)
    staleHot: Row<[slm, doctor, dept, leads, valL, avgAge]>[];      // 5
  };
  slm: {
    window: string;                                                  // "1–19 Jun 2026 · Hitech City" (different window!)
    cards: {captured, capPct, advised, advPct, won, wonPct, lost, lostPct, pipe, pipePct, pipeVal: number};
    monthly: {labels:string[8]; rxCapture; advIP; opipER; opipNoER: number[8]};
    callCoverage: {labels:string[5]; done; donePct; notAttempted; naPct; attemptedNC: number[5]};  // Feb 26..MTD
    converted: {labels:string[4]; inorganic:number[4]; organic:number[4]; fuPerConv:number};        // Mar 26..MTD
    report: Row<[slm, captured, advised, won, wonPct, lost|null, lostPct|null, pipe, pipePct, rxCapPct]>[]; // 7
    jethulaLDrill: Row<[label, a,b,c,d,e,f]>[];                      // hand-made drill for one SLM
    reportTotal: {captured, advised, won, wonPct, lost, lostPct, pipe, pipePct, rxCap: number};
    notAttempted: {vol:number};
    callDrill: Row<[date 'dd/mm/yyyy', uhid, patient, doctor, dept, slm, status:'Never Attempted'|'Followup Completed'|'Attempted But Not Completed']>[]; // 14
    convertedRows: Row<[date, uhid, patient, doctor, dept, slm, type:'Inorganic'|'Organic']>[]; // 10
  };
}
```

Date formats are mixed: `"Wed, 01 Jul 2026"` (compliance/pipeline/lost) and `"10/06/2026"` (slm). The payload must reproduce the format each table expects.

### 1b. Other static data literals (each must come from the payload)

| Global                                       | L / B           | Shape (abridged)                                                                                                                                                                                                                              | Example                                                                               | Card.                                                                                                                                                                                                           |
| -------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------- | ----- | ------------ | ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --- |
| `C`                                          | L1759 / B558546 | `{navy,…:hex}`                                                                                                                                                                                                                                | theme colours (not data)                                                              | —                                                                                                                                                                                                               |
| `GROUP_UNIT_DEFS`                            | L1987 / B579305 | `{name, live:boolean, scale, health}[]`                                                                                                                                                                                                       | `{name:'Hitech City',live:true,scale:1,health:.62}`                                   | **10 units** (1 live + 9 synthetic)                                                                                                                                                                             |
| `VIEWMETA`                                   | L2051 / B583957 | `Record<view,{t,c,w:htmlDateLabel,toggle}>`                                                                                                                                                                                                   | `w:'<b>1–4 Jul 2026</b>'`                                                             | 10 (+doctor)                                                                                                                                                                                                    |
| `PERIOD_BUCKETS`                             | L2098 / B586755 | `{QoQ:string[4], YoY:string[3]}`                                                                                                                                                                                                              | `'Q3 FY25'…`                                                                          | —                                                                                                                                                                                                               |
| `METRIC_OWNERS`                              | L2273 / B596502 | `Record<'capture'                                                                                                                                                                                                                             | 'advisory'                                                                            | 'conversion'                                                                                                                                                                                                    | 'pipeline',{role,name,title,email,scope}>`                            | Rajesh Menon, hitech.opshead@…                                               | 4                                   |
| `METRIC_INSIGHTS`                            | L2279           | `Record<key, ()=>string>` (hand-written prose with figures)                                                                                                                                                                                   | "Capture compliance is at 67%…"                                                       | 4                                                                                                                                                                                                               |
| `DEPT_ECON`                                  | L2333 / B602051 | `Record<dept,{opd3mo, adv, conv, arpd:₹}>`                                                                                                                                                                                                    | Cardiology `{9600,.06,.35,180000}`                                                    | 18                                                                                                                                                                                                              |
| `LINAC_DATA`                                 | L2848 / B647362 | `{billed,captured,advised,started,pipeline,lost,revenueL,avgCourseL,machineUtil,waitDays,trendLabels[5],trend[5]}`                                                                                                                            | —                                                                                     | 1                                                                                                                                                                                                               |
| `CONV_COLS` / `FLASH_COLS`                   | L2925 / L4079   | column header strings                                                                                                                                                                                                                         | —                                                                                     | 17 / 14                                                                                                                                                                                                         |
| `PAGE_FILTERS`                               | L3503 / B713077 | HTML snippets per page                                                                                                                                                                                                                        | —                                                                                     | 4                                                                                                                                                                                                               |
| `KPI_END_MONTH`                              | L3648 / B725805 | `6` (= July, hard-pinned)                                                                                                                                                                                                                     | —                                                                                     | —                                                                                                                                                                                                               |
| `gstate`                                     | L3660 / B726717 | `{persona, period:'MoM'                                                                                                                                                                                                                       | 'QoQ'                                                                                 | 'YoY', payor:'All'                                                                                                                                                                                              | 'CTI'                                                                 | 'Non-CTI', casemix, dateFrom:'2026-07-01', dateTo:'2026-07-04', datePreset}` | —                                   | —     |
| `DP_TODAY`                                   | L3669 / B727344 | `'2026-07-04'`                                                                                                                                                                                                                                | —                                                                                     | —                                                                                                                                                                                                               |
| `UNIT_SPOC` / `UNIT_OPS_HEAD`                | L3746 / L3757   | `Record<unit,email>`                                                                                                                                                                                                                          | `hitech.spoc@carehospitals.com`                                                       | 10 each                                                                                                                                                                                                         |
| `NC_PAYORS`                                  | L3805 / B736144 | `string[]`                                                                                                                                                                                                                                    | `'Cash / Self-pay','EHS','CGHS','Aarogyasri','TPA – Star Health','TPA – Care Health'` | 6 payors                                                                                                                                                                                                        |
| `CLUSTER_DEFS`                               | L3880 / B742633 | `{name, units:string[]}[]`                                                                                                                                                                                                                    | Hyderabad Central/West/Outer                                                          | **3 clusters**                                                                                                                                                                                                  |
| `ADM_PCT_TARGET`, `REV_TARGET_MULT`          | L3891–92        | `0.30`, `1.15`                                                                                                                                                                                                                                | targets (config)                                                                      | —                                                                                                                                                                                                               |
| `MOM_HEADERS`                                | L3974 / B748569 | `string[28]`                                                                                                                                                                                                                                  | `"Nov'25 Adv-Adm"`…`"Jul'26 Adv-Adm"`, OPD Billed, …                                  | 28 cols                                                                                                                                                                                                         |
| `MOM_DATA`                                   | L3975 / B749089 | `Row<[dept, doctor                                                                                                                                                                                                                            | 'Total'                                                                               | '', advAdm×9 months (Nov25..Jul26), advAdmWindow, opdBilled, captured, comp, advised, advPct, admFromAdv, admHIS, opipPct, pipeline, pipePct, pipeValL, lost, lostPct, wayforward, revenue, remarks:string]>[]` | **53 KB**, contains real patient UHIDs and names in free-text remarks | 152 rows, 36 depts, 115 doctors                                              |
| `REPORT_DATA`                                | L3977 / B802284 | `Row<[dept, doctor, opdBilled, admAdvised, admFromAdv, pipeline, pipeValL, convAdvMTD, convAdvLMTD, opipMTD, opipLMTD, momVar, lost, lostPct]>[]`                                                                                             | —                                                                                     | 15                                                                                                                                                                                                              |
| `SETTINGS_STATE`                             | L4256 / B826064 | `{users:{name, role, units, pages}[]}`                                                                                                                                                                                                        | Ritesh Mittal / Group CEO                                                             | 5 users                                                                                                                                                                                                         |
| `EXC_KPIS`                                   | L4267 / B826728 | `{key,label,dir:'below'                                                                                                                                                                                                                       | 'above',thr,unit}[]`                                                                  | compliance below 85                                                                                                                                                                                             | 8                                                                     |
| `MATRIX_KPIS_DEF`                            | L4444 / B844125 | `{key,label,advLabel,goodDir,budget,advBudget,sameBoth?}[]`                                                                                                                                                                                   | compliance 0.95                                                                       | 10                                                                                                                                                                                                              |
| `LEAGUE_SERVICES` / `CMD_MOM_SERVICES`       | L4576 / L5772   | `string[7]`                                                                                                                                                                                                                                   | Admission, PET-CT, CT, MRI, USG, LAB, Pharmacy                                        | 7                                                                                                                                                                                                               |
| `ADVISED_SERVICES`                           | L4814 / B868456 | `{id,label,sub,unit,series:number[5],target,targetLabel,best,bestVal,status,accent}[]`                                                                                                                                                        | opip series `[3.2…5.0]`                                                               | 8 services                                                                                                                                                                                                      |
| `ADVISED_DETAIL`                             | L4825 / B870035 | `Record<svc,{fulfilledLabel, funnel:{captured,advised,fulfilled}, trendLabels[5], trend[5], deptDoc:Row<[dept,doctor,captured,advised,advPct,convPct,bic]>[], breakup:{…}, topProc:Row<[proc,dept,doctor,n]>[5], topDx:Row<[dx,dept,n]>[5]}>` | 9.5 KB                                                                                | 8 svcs × ~6 docs                                                                                                                                                                                                |
| `ADVISED_DX_CONSTANT` / `ADV_DEPT_BEST_UNIT` | L5046 / L5055   | `Row<[dx,dept,n]>[]` / `Record<dept,unit>`                                                                                                                                                                                                    | —                                                                                     | —                                                                                                                                                                                                               |
| `ADV_DOCTOR_DIRECTORY`                       | L5069 / B882230 | `{unit                                                                                                                                                                                                                                        | cluster                                                                               | group: {name, dept, billed, cap, adv, adm, rx}[]}`                                                                                                                                                              | `'Dr V Chandra · Gachibowli'`                                         | 14/8/8                                                                       |
| `OPP_DATA`                                   | L5248 / B893869 | `{cards:{billed,rxIssued,rxIn,rxOut,oppPct,fillPct,revenueL,avgBasket}, depts:Row<[dept,opd,rx,in,out,revL]>[8], leak:Row<[reason,n]>[5], trend:{labels[8], billed,rxPct,oppPct,fillPct,outPct,revenue}}`                                     | —                                                                                     | —                                                                                                                                                                                                               |
| `DIAG_CFG`                                   | L5378 / B904909 | `{share,drop,fuBand,fuAlert,staleJump}` (localStorage `octaDiagCfg`)                                                                                                                                                                          | —                                                                                     | —                                                                                                                                                                                                               |
| `DIAG_DATA`                                  | L5390 / B905643 | `Record<'compliance'                                                                                                                                                                                                                          | 'advrate'                                                                             | 'opip'                                                                                                                                                                                                          | 'opp'                                                                 | 'pet'                                                                        | 'ct'                                | 'mri' | 'pharm'      | 'lab' | 'linac', {metric, now, prev, unit, target?, benchmark?, volNoun, outNoun, service, valPerL, specs | capGaps: Row<[dept, sharePct, deltaPct | compPct, now, prev]>[5], opd:{prev,now}, adv:{prev,now}, adviseDrop:{dept,share,prev,now,doctor,dPrev,dNow,dCaptured,bestDoc,bestPct}, pipe:{fuNaBand[4],fuNaNow,stalePrev,staleNow,staleValL,worstSlm,worstSlmFu,bestSlm,bestSlmFu}}>` | 7.3 KB; feeds the diagnostic panel | 10  |
| `CMD_KPIS`                                   | L5728 / B932885 | `{key, label, series:number[5–7], target, targetLabel, best:unitName, bestVal, accent, nav, info, adv?:{label, series, target, bestVal, info}}[]`                                                                                             | compliance `[95,98,90,93,73,68,67]`                                                   | **10 KPI cards**                                                                                                                                                                                                |
| `CMD_MOM_COLS`                               | L5774 / B937052 | `['MTD','May 2026',…,'Nov 2025']`                                                                                                                                                                                                             | —                                                                                     | 8                                                                                                                                                                                                               |
| `FOCUS_DATA`                                 | L5962 / B947266 | `Record<'compliance'                                                                                                                                                                                                                          | 'admission'                                                                           | 'advise',{metric,bench,unit,base,now,short,note, rows:{dept,share,val,base,pts,gapN, docs:{name,val,base,gapN}[2]}[3]}>`                                                                                        | Orthopaedics 57%                                                      | 3 × 3 × 2                                                                    |
| **v21 layer** `ROLES`                        | L6105 / B956895 | `Record<roleKey,{label, cls:'lead'                                                                                                                                                                                                            | 'ops'                                                                                 | 'doc'                                                                                                                                                                                                           | 'admin', persona:'unit'                                               | 'cluster'                                                                    | 'group', land:view, tabs:boolean}>` | —     | **11 roles** |
| `SESSION`                                    | L6119 / B958205 | `{role, unit, name, doctor}`                                                                                                                                                                                                                  | `{role:'unit-head', unit:'Hitech City', name:'A. Rao', doctor:'Dr Suresh Rao'}`       | 1                                                                                                                                                                                                               |
| `TODAY`, `DOC_STATE`                         | L6214 / L6236   | `'Sat, 4 Jul 2026'`, `{name, dept}`                                                                                                                                                                                                           | —                                                                                     | —                                                                                                                                                                                                               |

**Cardinalities seen in the prototype:** 10 units, 3 clusters, 32 departments in compliance (19 in conversion, 36 in MOM), **216 distinct "Dr …" names** across all datasets (none are joined by ID), 11 SLM names, 6 payors, 7–9 services, patient-level lists of 7–18 sample rows each (while the totals say 148 / 1,109 / 358 / 136). Periods: Nov 2025 … MTD Jul 2026.

### 1c. Generated data (seeded PRNG, `seeded(seed)` L1986: LCG `s=(s*9301+49297)%233280`)

Synthetic generators, all deterministic. Every one must be replaced or fed real data:

| Function                         | L            | What it fabricates                                                                     | Seed                       |
| -------------------------------- | ------------ | -------------------------------------------------------------------------------------- | -------------------------- |
| `makeSampleUnit(def, DB)`        | L1999        | the 9 non-live units' full rule-input objects (same shape as `fromDashboardDB` output) | `name.length*7+scale*1000` |
| `emrOctaOf(captured, s)`         | L2582        | OCTA/EMR split per dept/doctor row                                                     | `s.length*17+captured*3`   |
| `pipeLastActivity(r)`            | L3194        | last-activity date (anchored to `'2026-07-04'`)                                        | UHID                       |
| `buildReconRows()`               | L3248        | HIS-admits-not-tracked list (whole list synthetic)                                     | fixed                      |
| `buildLostLeadRows()`            | L3323        | expands 10 lost rows with reason/payor/notes/admType                                   | fixed                      |
| `ncEstimate`, `ncPayor`          | L3806–07     | never-called estimate ₹ and payor                                                      | UHID                       |
| `matrixActual`, `matrixActualOp` | L4463, L4474 | **CT/MRI/PET/LINAC/Pharm/Lab actuals per unit** and the advised-basis numbers          | unit name                  |
| `staleLeadsFor(u, svc)`          | L4580        | stale CTI lead rows per unit (fake UHIDs `UH…`)                                        | unit name                  |
| `cmdMomRows(sv)`                 | L5784        | every non-Admission service row in the MoM table (scaled copies of Admission)          | service name               |
| `scopeSeries(k, units, scope)`   | L5843        | **cluster/group KPI-card trend lines** (unit series × random factor)                   | scope label                |
| `renderDoctor` → `seedFor(name)` | L6243–44     | **the entire Doctor page**                                                             | doctor name                |
| `sparkline`                      | L3531        | `Math.random` only for an SVG id (harmless)                                            | —                          |

---

## 2. Read entry points: one DB object or scattered?

**Scattered.** There is no single data object. Reads go to about 28 globals plus about 13 generators. `RENDER` (L6057) maps view → builder, and `go(v)` (L2168, wrapped again in script #4) calls `RENDER[v]()` once per view, cached in `rendered[v]`.

| View (`RENDER` key) | Builder (L)                                   | Reads                                                                                                                                                                                                      |
| ------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| command             | `renderCommand` L2242                         | `getGroup()`, `CMD_KPIS`, `activeKpis()`, `cmdMomBody`→`cmdMomRows` (`DB.slm.monthly` + seeded), `focusSection`→`FOCUS_DATA`, `ACTIVE_UNIT`                                                                |
| compliance          | `renderCompliance` L2589                      | `DB.compliance`, `diagPanel('compliance')`→`DIAG_DATA`/`CMD_KPIS`, `emrOctaOf`, `fillComplianceTables` L2650                                                                                               |
| conversion          | `renderConversion` L2727                      | `DB.conversion`, `DB.slm.monthly`, `svcTab` (L2826)→`renderLinac` (`LINAC_DATA`,`ADVISED_DETAIL`)/`renderOpp` L5273 (`OPP_DATA`), `fillConversionTable` L2990, `renderCapGapBody` L2443 (`DB`,`DEPT_ECON`) |
| advised             | `renderAdvised` L5214                         | `ADVISED_SERVICES`, `ADVISED_DETAIL`, `ADVISED_DX_CONSTANT`, `ADV_DEPT_BEST_UNIT`, `ADV_DOCTOR_DIRECTORY`, `OPP_DATA`, `CMD_KPIS`                                                                          |
| pipeline            | `renderPipeline` L3018                        | `DB.pipeline`, `fillPipelineSlm` L3061, `fillPipeFull` L3173, `pipeLastActivity`                                                                                                                           |
| slm                 | `renderSlm` L3071                             | `DB.slm`, `fillSlmReport` L3142, `fillSlmCalls` L3221, `fillSlmConv` L3233                                                                                                                                 |
| cluster             | `renderCluster` L4742                         | `getGroup()`, `CLUSTER_DEFS`, `ACTIVE_CLUSTER`, `scopedKpiCards`, `buildKpiMatrix` L4500 (`matrixActual*`), `buildLeagueMatrix`/`leagueBody` L4621 (`staleLeadsFor`)                                       |
| group               | `renderGroup` L3932                           | `getGroup()` (`aggregates`, `priorities`), same matrix and league                                                                                                                                          |
| reports             | `renderReports` L4000                         | `MOM_HEADERS`, `MOM_DATA`, `REPORT_DATA`                                                                                                                                                                   |
| settings            | `renderSettings` L4342                        | `SETTINGS_STATE`, `EXC_KPIS`, `METRIC_OWNERS`, `STATUS_BANDS`, `DIAG_CFG`, `DEFAULT_CONFIG`                                                                                                                |
| doctor (v21)        | `renderDoctor` L6244                          | fully synthetic (`seedFor`)                                                                                                                                                                                |
| modals              | `openModal(key)` L3401                        | `DB.*`, `OPP_DATA`, recon/lost/never-called builders                                                                                                                                                       |
| priority queue      | `buildPriorities` L2561                       | `OCTARules.evaluate(OCTARules.fromDashboardDB(DB), window.OCTA_CONFIG)`                                                                                                                                    |
| group engine        | `getGroup` L3890                              | `buildGroup()` L2041 → `makeSampleUnit` → `OCTARules.evaluateGroup` (cached in `GROUP_CACHE`)                                                                                                              |
| filter options      | `populatePageFilterOptions` L3514, boot L6058 | `DB.compliance.depts`, `DB.pipeline.slmRows`, …                                                                                                                                                            |

**Also hard-coded in render templates:** about 83 figure tokens in HTML strings (`renderPipeline` 20, e.g. `₹640.7 L`, `14 days`, `150 leads`; `renderSlm` 16; `openModal` 8; `renderConversion` 7; `renderLostModal` 5; `sendLeads` 3 = `214 / ₹3.84 Cr`, `144 / ₹2.57 Cr`). Hand-written insight prose in `renderSlm`, `renderConversion` and `renderPipeline` names doctors and SLMs and quotes figures ("Sikindhar (87%) and Shaik Alnabi (77%)…"). The literal `'Hitech City'` appears 38 times. `downloadOppReport` (L5359) and `emailHcoDirect` (L4802) also embed figures.

---

## 3. Role picker

- **Storage:** `SESSION` (L6119, script #4 closure, also `window.OCTA_SESSION`) = `{role, unit, name, doctor}`. `ROLES` (L6105) holds 11 roles: `unit-head, cluster-head, group-ceo, ops-head, opd-manager, slm-head, slm, coordinator, finance, doctor, admin`.
- **Consumers:** `roleCfg()` L6122, `can(view)` L6123 (gates `go`), `paintUser()` L6153 (name chip), `applyRole()` L6164. `applyRole()` sets `gstate.persona = cfg.persona`, shows or hides `.nav-btn` and `#gf-unit`, then `navTo(cfg.land)`.
- **Sign-in UI:** `window.OCTA_V21_signIn` (L6184) draws a veil with `<select id=si-role>` and `<select id=si-unit>` (5 hard-coded units), writes `SESSION.role/unit`, then calls `applyRole()`. "Log out" calls the same function.
- **Gap:** `SESSION.unit` is **only displayed**. It never calls `setActiveUnit()`, so `ACTIVE_UNIT` stays `'Hitech City'` (L5892) and `ACTIVE_CLUSTER = CLUSTER_DEFS[0]` (L3886). The client does not scope anything; the **server payload must do all scoping**. Drill-downs call `setPersona('unit')` (L3737) and `drillUnit`, which is fine as long as the payload only contains authorised units.
- **Boot order:** script #3's `boot()` IIFE (L6058) calls `navTo('command')` at parse time. Script #4's `start()` (L6311) runs `mountUserMenu(); mountDoctorView(); applyRole(); OCTA_V21_signIn();`.

**Minimal patch point:** in `start()`, replace `applyRole(); OCTA_V21_signIn();` with:

```js
const p = window.OCTA_PRINCIPAL; // set by loader from GET /uat/auth/session
SESSION.role = ROLE_MAP[p.roleId] || "unit-head"; // ROLE_MAP: roleId → ROLES key (11 entries)
SESSION.name = p.displayName;
SESSION.doctor = p.displayName;
const u = window.OCTA_PAYLOAD.scope; // server-resolved names for authorizedUnits
SESSION.unit = u.homeUnit;
setActiveUnit(u.homeUnit);
if (u.homeCluster) ACTIVE_CLUSTER = u.homeCluster;
applyRole();
```

Then change the Log-out button (L6142 `onclick="OCTA_V21_signIn()"`) to `location.href='/uat/auth/logout'`. That is about 15 LOC. Delete `OCTA_V21_signIn` (or leave it unused).

---

## 4. User actions that need a backend

| Kind                                                                 | Functions (L)                                                                                                                                                                                                                                                                                                                                                                                   | Current mechanism                                                                                                                                                                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Email (13 `mailto:` sites)**                                       | `emailOwner` L2312, `emailComplianceSLM` L2676, `workNowStale` L3211, `emailReconList` L3310, `emailLostList` L3375, `sendLeads` L3487, `emailSpoc` L3747 (+`emailBtn`), `sendMail` L3766 (used by `emailMissedCaptures` L3772, `emailAdvDoctor` L3789, `emailNeverCalled` L3808), `testException` L4305, `emailHco` L4568, `emailStaleList` L4715, `emailAllHco` L4725, `emailHcoDirect` L4802 | `window.location.href='mailto:'+to+…`. Addresses are guessed (`docEmail(name)`, `excEmail(name)`, `UNIT_SPOC`/`UNIT_OPS_HEAD` maps). There is **no composer UI in v21**; the PRD (§Actions, D-composer) requires one. |
| **Exports (Excel, as TSV `.xls` Blob)**                              | `downloadConvReport` L2939, `downloadPipeUhid` L3201, `downloadLostList` L3385, `downloadCustomReport` L4156, `exportReportXLS` L4179, `exportMomXLS` L4231, `downloadOppReport` L5359                                                                                                                                                                                                          | client-side `new Blob` + `a.download`                                                                                                                                                                                 |
| **Export (PDF)**                                                     | `downloadCustomPDF` L4168                                                                                                                                                                                                                                                                                                                                                                       | `window.open` + `print()`                                                                                                                                                                                             |
| **Settings writes (localStorage)**                                   | `saveStatusBands` L4409 (`octaStatusBands`, `octaDiagCfg`), `saveExceptions` L4292 (`octaExceptions`), `saveMetricOwners` L4326 (`octaMetricOwners`), `applyThresholds` L4422 (in-memory `window.OCTA_CONFIG` only, lost on reload)                                                                                                                                                             | readers: `STATUS_BANDS` L3585, `EXC_STATE` L4277, `METRIC_OWNERS` override L2273 area, `DIAG_CFG` L5378                                                                                                               |
| **Saved views**                                                      | `saveConvTemplate` L2978 / `loadConvTemplates` L2970 / `storeConvTemplates` L2971 / `applyConvTemplate` (`octaConvViews`)                                                                                                                                                                                                                                                                       | localStorage; conversion table only. Flash/Custom column sets (`FLASH_HIDDEN`, `CUSTOM_COLS`) are not persisted.                                                                                                      |
| **User admin**                                                       | "+ Add user" and "Edit" buttons in `renderSettings`                                                                                                                                                                                                                                                                                                                                             | `alert('In production: …')` stubs                                                                                                                                                                                     |
| **Schedules / shared reports / follow-up escalations (2-day/4-day)** | —                                                                                                                                                                                                                                                                                                                                                                                               | **Not implemented in v21 at all** (PRD §Scope L188–192)                                                                                                                                                               |
| Follow-up requests                                                   | only as `mailto:` bodies (`workNowStale`, `sendLeads`, `emailNeverCalled`)                                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                     |

---

## 5. How `OCTARules.fromDashboardDB` maps DB to rule input (L1591, B546991)

The output is the **unit rule-input** shape that `evaluate()` and `evaluateGroup()` consume. `makeSampleUnit` emits the same 34 keys (verified identical).

| Rule-input field                                       | Source in `DB`                                                                               | Note                                                                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------- |
| `window`                                               | literal `'1–4 Jul 2026'`                                                                     | **hard-coded**                                                                                                                        |
| `billed, captured, advisedN, trackedAdmits, hisAdmits` | `conversion.cards.{billed,captured,advised,admitted,hisAdm}`                                 |                                                                                                                                       |
| `convPct`                                              | `conversion.cards.convPct/100`                                                               |                                                                                                                                       |
| `opipWithER`                                           | last of `slm.monthly.opipER` /100                                                            |                                                                                                                                       |
| `pipelineOpenN, pipelineValueL`                        | `pipeline.vol, pipeline.valueLacs`                                                           |                                                                                                                                       |
| `pipelineWindowN`                                      | `conversion.cards.pipeline`                                                                  |                                                                                                                                       |
| `ageBuckets, estimateYes, challenges`                  | `pipeline.ageBuckets, pipeline.estimate.yes, pipeline.challenges`                            | `computeMetrics` matches labels by regex: `/^14                                                                                       | > ?1 month/`(stale),`/no decision | not marked/i`. **Labels must match exactly.** |
| `pockets[]`                                            | `pipeline.slmRows → {slm,dept,doctor,leads:r[3],valueL:r[5],avgAge:r[7]}`                    |                                                                                                                                       |
| `deptConv[]`                                           | `conversion.depts → {dept:d[0],billed:d[1],captured:d[5],advisedN:d[7],advisedPct:d[8]/100}` |                                                                                                                                       |
| `reconCapNotBilled`                                    | `{n: 148 /*literal*/, valueL: compliance.recon.capNotBilled.leak/1e5}`                       | **n hard-coded** (should be `.vol`)                                                                                                   |
| `reconBilledNotCap.n`                                  | `compliance.recon.billedNotCap.vol`                                                          |                                                                                                                                       |
| `overCaptureRows`                                      | `compliance.depts` where captured > billed                                                   |                                                                                                                                       |
| `complianceSeries/Labels`                              | `compliance.trend.capture/labels`                                                            |                                                                                                                                       |
| `advIPSeries`                                          | `slm.monthly.advIP`                                                                          |                                                                                                                                       |
| `lost`                                                 | `{n: leadLost.vol, valueL: leadLost.valueLacs, byDeptSample: leadLost.rows[*][3]}`           | `lostTopDept` is computed from the **10 sample rows**. Real data must send all lost leads' depts (or change this to per-dept counts). |
| `moveHospitalN`                                        | `conversion.moveHospital.vol`                                                                |                                                                                                                                       |
| `slmReport`                                            | `slm.report → {name:r[0], advised:r[2], wonPct:r[4]}`                                        |                                                                                                                                       |
| `inorganicShare`                                       | literal `0.91`                                                                               | **hard-coded**                                                                                                                        |
| `fuPerConv`                                            | `slm.converted.fuPerConv`                                                                    |                                                                                                                                       |
| `neverAttSeriesPct`                                    | `slm.callCoverage.naPct`                                                                     |                                                                                                                                       |
| `neverAttN`                                            | literal `61`                                                                                 | **hard-coded** (= `slm.notAttempted.vol`)                                                                                             |
| `neverAttTotal`                                        | `slm.cards.advised`                                                                          |                                                                                                                                       |
| `neverAttERShare`                                      | share of `callDrill` 'Never Attempted' rows with dept/doctor matching /Emergency/            | computed from sample rows                                                                                                             |
| `leadSourceBlank`                                      | `conversion.leadSourceBlank`                                                                 |                                                                                                                                       |
| `services`                                             | `null`                                                                                       | per-service rules, so `svc_*` states are MISSING                                                                                      |
| `incentiveConfigured`                                  | `false`                                                                                      |                                                                                                                                       |

Config: `DEFAULT_CONFIG` (L1129) plus `window.OCTA_CONFIG` overrides (Settings → `applyThresholds`). Group: `evaluateGroup(units[{name,live,data}])` → `{config, units[{name,live,data,out,metrics,states,score,redN,amberN}], aggregates{billed,captured,advisedN,hisAdmits,pipelineValueL,pipelineOpenN,staleN,leakL,missedN,lostValueL,groupStaleRiskL,compliancePct,advisedPct,opipPct,staleShare}, groupFired, priorities}`.

**Recommendation:** the API sends `ruleInput` per unit, already in this 34-key shape and built server-side from the semantic layer. That fixes the four hard-coded fields and lets `makeSampleUnit` become one line. Keep `fromDashboardDB` unchanged for the engine's own CLI and fixtures.

---

## 6. Date and period handling

- **Nothing is stored per day.** Everything is pre-aggregated for fixed windows:
  - Point-in-time: `1–4 Jul 2026` (compliance, conversion).
  - SLM: `1–19 Jun 2026`, a different window on the same screen set.
  - Pipeline: snapshot `4 Jul 2026`.
  - Lost leads: `1 Jun – 4 Jul`.
  - Cluster/group: labelled `YTD 2026`.
- **Monthly series:** 8 points `Nov 25 … May 26, MTD` (`compliance.trend`, `conversion.trend`, `slm.monthly`, `OPP_DATA.trend`). `slm.callCoverage` has 5 (Feb 26–MTD), `slm.converted` 4, `ADVISED_*` 5 (`Nov…Mar`), `CMD_KPIS.series` 5–7, `MOM_HEADERS` 9 months Nov'25–Jul'26. The SLM table shows 10 column headers (`Sep 2025…MTD`) but only 8 have data.
- **Pinned "today":** `DP_TODAY='2026-07-04'` (L3669), `KPI_END_MONTH=6` (L3648), `gstate.dateFrom/To` (L3660), `TODAY='Sat, 4 Jul 2026'` (L6214), `VIEWMETA[*].w`, `foot-stamp` in boot, `new Date('2026-07-04')` in `pipeLastActivity`, and the `CMD_MOM_COLS` / `mCols` labels.
- **Filters do not re-query.** `setSeg` (L3661), `pickDatePreset` and `applyCustomDate` all funnel into **`refreshForFilters()` (L3733)**, which only re-renders the same data. `gstate.payor` is read by **nothing**. `gstate.casemix` filters only synthetic rows that have `admType`. QoQ/YoY (`trendAgg` L2100, `kpiTrend` L3650) split the 8 monthly points into fake labelled buckets (`PERIOD_BUCKETS`).
- `refreshForFilters` is the **single choke point** for refetching on a filter change.

---

## 7. Minimal-surgery plan

### Step 1: Load payload and session before the app scripts run (new, ~25 LOC)

`const DB = {...}` and the other data consts are evaluated at parse time, and `boot()` runs immediately, so the data must exist before script #3 executes.

- Move scripts #3 and #4 into a same-origin static file (`octa-app.js`). Leave Chart.js (#1) and the engine (#2) as-is, or make them static files too.
- Add a small inline loader:

```js
Promise.all([
  fetch("/uat/auth/session", { credentials: "include" }).then((r) => r.json()),
  fetch("/uat/octa/payload?" + qs, { credentials: "include" }).then((r) =>
    r.json(),
  ),
])
  .then(([s, p]) => {
    window.OCTA_PRINCIPAL = s.principal;
    window.OCTA_PAYLOAD = p;
    const el = document.createElement("script");
    el.src = "/static/octa-app.js";
    document.body.appendChild(el);
  })
  .catch(() => {
    /* render "data unavailable" */
  });
```

- This also removes the 1 MB single-asset problem: HTML+CSS is ~0.5 MB and app JS is ~0.46 MB. Raising the cap also works if the file must stay single.

### Step 2: Rebind data consts (about 35 one-line edits)

Replace each literal with `= P.<key>` (`const P = window.OCTA_PAYLOAD;` at the top of script #3):

- `DB` (deletes about 220 lines, L1761–1984)
- `CMD_KPIS`, `DIAG_DATA`, `FOCUS_DATA`
- `ADVISED_SERVICES`, `ADVISED_DETAIL`, `ADVISED_DX_CONSTANT`, `ADV_DEPT_BEST_UNIT`, `ADV_DOCTOR_DIRECTORY`
- `OPP_DATA`, `LINAC_DATA`, `DEPT_ECON`, `METRIC_OWNERS` (and `METRIC_INSIGHTS` → strings from the payload)
- `MOM_HEADERS`, `MOM_DATA` (deletes the 53 KB line), `REPORT_DATA`
- `SETTINGS_STATE`, `EXC_KPIS` thresholds, `MATRIX_KPIS_DEF` budgets
- `CLUSTER_DEFS`, `GROUP_UNIT_DEFS`, `UNIT_SPOC`, `UNIT_OPS_HEAD`, `NC_PAYORS`
- `DP_TODAY`, `KPI_END_MONTH`, `gstate.dateFrom/dateTo`, `TODAY`, `CMD_MOM_COLS`, `PERIOD_BUCKETS`
- `VIEWMETA[*].w`, plus the `foot-stamp` and `mh-brand` texts

Estimate: **~40 LOC changed, ~380 lines deleted.**

### Step 3: Kill the generators (13 functions, ~150 LOC)

- `makeSampleUnit` → `return {name:def.name, live:true, data:P.units[def.name].ruleInput};`
- `matrixActual`/`matrixActualOp` → `P.units[u.name].matrix[key][BASIS]`
- `scopeSeries` → `P.scopes[scope].kpiSeries[k.key]`
- `cmdMomRows` → `P.unit.mom[sv]`
- `staleLeadsFor` → `P.units[u.name].staleLeads`, or a lazy GET
- `emrOctaOf` → fields on the rows
- `pipeLastActivity` → `fullDetail` column 11
- `buildReconRows` / `buildLostLeadRows` / `ncEstimate` / `ncPayor` → payload rows
- `renderDoctor` → `P.doctor`, or `GET /uat/octa/doctor?name=`

### Step 4: De-hardcode render templates (~100 LOC)

- Replace the ~83 figure tokens with `${…}` from DB (e.g. `renderPipeline`'s `₹640.7`, `14 days`, `150`, `10 of 358`, the `76` fallback; `sendLeads` segments; `renderCompliance` "▼ 26 pts vs Dec-25").
- Replace or **remove** the hand-authored narrative paragraphs in `renderSlm`, `renderConversion`, `renderPipeline` and `METRIC_INSIGHTS`. Their content is specific to the July sample and will be false on real data. The rule engine's `priorities[].headline/detail` is the data-driven substitute.
- Replace the 38 `'Hitech City'` literals with `ACTIVE_UNIT`.
- This is the one place where "pixel-perfect" has to give: layout stays, sentences change.

### Step 5: Filters refetch (~25 LOC)

- Make `refreshForFilters()` async: refetch `/uat/octa/payload?from&to&payor&casemix&unit&period`, then copy the new data into the existing objects in place. They are `const`, so use `Object.assign` / `splice` rather than reassigning.
- Reset caches: `GROUP_CACHE=RECON_ROWS=LOSTLEAD_ROWS=null; OPP_RENDERED=LINAC_RENDERED=false; Object.keys(rendered).forEach(k=>rendered[k]=false)`. Then `go(state.view,{noPush:true})`.
- `setBasis` and `applyThresholds` stay client-side.

### Step 6: Role (~15 LOC)

See §3.

### Step 7: Actions (~60 LOC)

- One helper `octaAction(kind, payload)` → `POST /uat/octa/actions/{email|export-audit|followup}`.
- Replace the 13 `window.location.href='mailto:…'` sites with `octaMail(to, subj, body, {rows})`, which POSTs to `/uat/octa/actions/email` and toasts the result. The server resolves recipients from the staff directory, so drop `docEmail`/`excEmail` guessing.
- 8 export functions: keep client-side generation (the data is already scoped) and add `octaAction('export-audit',{name,filters:gstate,unit:ACTIVE_UNIT})` (PRD: logged). Add the PRD-mandated header row (unit, period, filters) in `exportReportXLS`, `exportMomXLS` and the others (~2 LOC each).
- Settings: one shim `octaStore = {get:k=>P.settings[k], set:(k,v)=>{P.settings[k]=v; fetch('/uat/octa/settings/'+k,{method:'PUT',body:JSON.stringify(v)})}}`. Swap it in for the 10 `localStorage.getItem/setItem` calls (keys `octaConvViews|octaExceptions|octaMetricOwners|octaStatusBands|octaDiagCfg`) and persist `OCTA_CONFIG` in `applyThresholds`.

### Total estimate

| Item                                                                         | LOC                                                                          |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Client edits                                                                 | **~420 changed / ~400 deleted** in the 6.3k-line file, plus a ~25 LOC loader |
| Not counted: payload builder                                                 | ~25 datasets × semantic-layer queries (the real cost)                        |
| Not counted: composer UI, schedules, saved/shared custom reports, user admin | new UI that v21 does not have                                                |

### Risks

1. **"Little to no improvement" conflicts with the PRD.** v21 has no email composer, schedules, shared reports, user admin or escalations. Doctor-page data is synthetic. Narrative text is hand-written for one week of one unit. Any of these means new UI.
2. **PRD L419 says "no client-side computation of KPIs".** v21 computes ratios, roll-ups (`renderCluster`, `evaluateGroup.aggregates`) and runs the rule engine in the browser. Either accept this as a documented deviation, or pre-compute `metrics/states/priorities` server-side and ship them (`getGroup` → `P.group`).
3. **CSP.** 135 inline `onclick=`, 32 `onchange=`, 4 inline `<script>` blocks, `style=` everywhere, and `window.open+document.write` (PDF). This requires `script-src 'self' 'unsafe-inline'` and `style-src 'unsafe-inline'`. No `eval` or `new Function` is used, so `'unsafe-eval'` is not needed. Use `connect-src 'self'` and `img-src 'self' data:`. Blob downloads need nothing extra.
4. **XSS / string breakage with real names.** 81 `innerHTML` writes plus inline handlers built by string concatenation (`openModal('…'+name+'…')`). Real names with `'` or `"` (e.g. D'Souza) will break handlers or allow injection. The server must escape or whitelist strings (strip `'"<>&`), or add an `esc()` on the ~20 handler-builders.
5. **PHI.** `MOM_DATA` remarks contain free-text UHIDs and patient names, and patient rows are shipped in bulk. PRD L463 requires minimisation. Ship patient-level lists only on drill (lazy GET), never in the main payload or in exports from leadership roles.
6. **Scope is not enforced client-side** (§3). The payload must contain only `authorizedUnits`, with `CLUSTER_DEFS` and `GROUP_UNIT_DEFS` filtered to match.
7. **Label coupling.** Rules regex-match the strings `'14 d – 1 mo'`, `'> 1 month'`, `'Not marked'` and `'No decision yet'`. Tables index positional arrays (e.g. `r[7]` = ageDays), so a wrong column order fails silently.
8. **Performance.**

   | Item                         | Size / note                                                                          |
   | ---------------------------- | ------------------------------------------------------------------------------------ |
   | Current static data per unit | ~100 KB (DB 18.6K, MOM 53K, ADVISED 9.5K, DIAG 7.3K, others)                         |
   | Leadership payload, 11 units | own-scope detail + 11 × `ruleInput` (~3 KB each) + matrix ≈ **150–250 KB gzip-able** |
   | Rendering                    | fine at that size                                                                    |
   | Volume note                  | ~100k OPD visits/month: never ship visits                                            |

   **Recommended granularity:**
   - KPI facts at **unit × department × doctor × month** (≈ 120 doctors × 13 months ≈ 1.5k rows/unit/yr), plus MTD and the selected custom range pre-aggregated server-side.
   - Pipeline open leads (~300–400/unit) can ship whole.
   - Recon, lost, never-called and call lists stay on drill only, paginated (e.g. billed-not-captured is ~8–10k/unit/month).
   - Trend series: monthly, last 13 months.
   - Date filter: the server re-aggregates for `[from,to]` (daily facts in Redshift, never in the browser).

9. **Load-order and `const` traps.** Scripts reference each other's globals at parse time (`seeded`, `OCTARules`, `rendered`). Keep the order #2 → #3 → #4 in the injected bundle. Refreshes must mutate objects in place.

---

## 8. Payload skeleton — `GET /uat/octa/payload?unit=&from=&to=&payor=&casemix=&period=`

```json
{
  "meta": {
    "schemaVersion": "v21.1",
    "asOf": "2026-11-02T06:00:00+05:30",
    "today": "2026-11-02",
    "window": {
      "from": "2026-11-01",
      "to": "2026-11-02",
      "label": "1–2 Nov 2026"
    },
    "slmWindow": {
      "from": "2026-10-01",
      "to": "2026-11-02",
      "label": "1 Oct – 2 Nov 2026"
    },
    "kpiEndMonth": 10,
    "monthLabels": [
      "Oct 25",
      "Nov 25",
      "Dec 25",
      "Jan 26",
      "Feb 26",
      "Mar 26",
      "Apr 26",
      "May 26",
      "Jun 26",
      "Jul 26",
      "Aug 26",
      "Sep 26",
      "MTD"
    ],
    "momCols": [
      "MTD",
      "Sep 2026",
      "Aug 2026",
      "Jul 2026",
      "Jun 2026",
      "May 2026",
      "Apr 2026",
      "Mar 2026"
    ],
    "periodBuckets": {
      "QoQ": ["Q3 FY26", "Q4 FY26", "Q1 FY27", "Q2 FY27"],
      "YoY": ["FY 2025", "FY 2026", "FY 2027"]
    },
    "viewWindows": {
      "command": "<b>Mon, 2 Nov 2026</b> · Morning brief",
      "pipeline": "<b>Snapshot · 2 Nov 2026</b>"
    }
  },
  "scope": {
    "homeUnit": "Hitech City",
    "homeCluster": "Hyderabad Central",
    "clusters": [
      {
        "name": "Hyderabad Central",
        "units": ["Hitech City", "Banjara Hills", "Nampally"]
      }
    ],
    "units": [
      {
        "name": "Hitech City",
        "orgId": "…",
        "unitId": "…",
        "spoc": "…@carehospitals.com",
        "opsHead": "…",
        "services": ["PET", "LINAC"]
      }
    ]
  },
  "db": {
    "compliance": {
      "billed": 0,
      "captured": 0,
      "rate": 0,
      "depts": [["Cardiology", 0, 0]],
      "coordinators": [["<coord>", "<dept>", "<doctor>", 0, 0]],
      "coordTotal": { "billed": 0, "captured": 0, "rate": 0 },
      "emrOctaSplit": { "octa": 0, "emr": 0 },
      "deptDoctors": { "Cardiology": [["Dr …", 0, 0]] },
      "trend": { "labels": ["…", "MTD"], "capture": [0] },
      "recon": {
        "capNotBilled": { "vol": 0, "leak": 0, "rows": [] },
        "billedNotCap": { "vol": 0, "rows": [] }
      }
    },
    "conversion": {
      "cards": {
        "billed": 0,
        "captured": 0,
        "capPct": 0,
        "advised": 0,
        "advPct": 0,
        "admitted": 0,
        "convPct": 0,
        "pipeline": 0,
        "hisAdm": 0,
        "opip": 0,
        "revenue": 0
      },
      "opdRevenueL": 0,
      "pipelineValueL": 0,
      "attribution": { "tracked": 0, "his": 0, "pct": 0 },
      "depts": [
        [
          "Cardiology",
          0,
          0,
          0,
          null,
          0,
          0,
          0,
          0,
          0,
          0,
          null,
          null,
          null,
          null,
          null
        ]
      ],
      "cardiologyDoctors": [["Dr …", 0, null, null, 0, 0, 0, 0, null, null]],
      "leadLost": {
        "vol": 0,
        "pct": 0,
        "valueLacs": 0,
        "window": "…",
        "reasons": [["Done on OP basis", 0]],
        "rows": [["Mon, 02 Nov 2026", "<uhid>", "<patient>", "<dept>"]]
      },
      "moveHospital": { "vol": 0, "rows": [] },
      "leadSourceBlank": false,
      "trend": {
        "labels": ["…", "MTD"],
        "advIP": [0],
        "opipER": [0],
        "opipNoER": [0]
      }
    },
    "pipeline": {
      "vol": 0,
      "valueLacs": 0,
      "avgAge": 0,
      "window": "snapshot as of 2 Nov 2026",
      "ageBuckets": [
        ["0 day", 0],
        ["1 day", 0],
        ["2–7 days", 0],
        ["8–14 days", 0],
        ["14 d – 1 mo", 0],
        ["> 1 month", 0]
      ],
      "stale": { "count": 0, "pct": 0, "over1mo": 0 },
      "estimate": { "yes": 0, "no": 0 },
      "challenges": [
        ["No decision yet", 0],
        ["Not marked", 0]
      ],
      "slmRows": [["<slm>", "<dept>", "Dr …", 0, 0, null, null, 0]],
      "slmTotal": { "vol": 0, "valLacs": 0, "avgAge": 0 },
      "fullDetail": [
        [
          "Mon, 02 Nov 2026",
          "<uhid>",
          "<patient>",
          "<slm>",
          "<dept>",
          "Dr …",
          "<payor>",
          0,
          "No",
          "No decision yet",
          "<lastActivity dd Mon>",
          "<lastNote>"
        ]
      ],
      "staleHot": []
    },
    "slm": {
      "window": "…",
      "cards": {
        "captured": 0,
        "capPct": 0,
        "advised": 0,
        "advPct": 0,
        "won": 0,
        "wonPct": 0,
        "lost": 0,
        "lostPct": 0,
        "pipe": 0,
        "pipePct": 0,
        "pipeVal": 0
      },
      "monthly": {
        "labels": [],
        "rxCapture": [],
        "advIP": [],
        "opipER": [],
        "opipNoER": []
      },
      "callCoverage": {
        "labels": [],
        "done": [],
        "donePct": [],
        "notAttempted": [],
        "naPct": [],
        "attemptedNC": []
      },
      "converted": {
        "labels": [],
        "inorganic": [],
        "organic": [],
        "fuPerConv": 1
      },
      "report": [["<slm>", 0, 0, 0, 0, null, null, 0, 0, 0]],
      "jethulaLDrill": [],
      "reportTotal": {},
      "notAttempted": { "vol": 0 },
      "callDrill": [],
      "convertedRows": []
    }
  },
  "cmdKpis": [
    {
      "key": "compliance",
      "label": "Compliance %",
      "series": [0],
      "target": 95,
      "targetLabel": "Benchmark",
      "targetApproved": false,
      "best": "<unit>",
      "bestVal": 0,
      "accent": "red",
      "nav": "goService('compliance')",
      "info": "…",
      "adv": null
    }
  ],
  "cmdMom": {
    "Admission": [["Prescription Capture Compliance", [0]]],
    "CT": []
  },
  "focus": {
    "compliance": {
      "metric": "Compliance",
      "bench": 95,
      "unit": "%",
      "base": "OPD Billed",
      "now": 0,
      "short": "prescriptions",
      "note": "…",
      "rows": []
    },
    "admission": {},
    "advise": {}
  },
  "diag": { "compliance": { "…": "same keys as DIAG_DATA" } },
  "advised": {
    "services": [],
    "detail": {
      "opip": {
        "fulfilledLabel": "Admitted",
        "funnel": {},
        "trendLabels": [],
        "trend": [],
        "deptDoc": [],
        "breakup": {},
        "topProc": [],
        "topDx": []
      }
    },
    "dxConstant": [],
    "deptBestUnit": {},
    "doctorDirectory": { "unit": [], "cluster": [], "group": [] }
  },
  "opp": { "cards": {}, "depts": [], "leak": [], "trend": {} },
  "linac": null,
  "deptEcon": { "Cardiology": { "opd3mo": 0, "adv": 0, "conv": 0, "arpd": 0 } },
  "metricOwners": {
    "capture": {
      "role": "…",
      "name": "…",
      "title": "…",
      "email": "…",
      "scope": "…"
    }
  },
  "metricInsights": { "capture": "…" },
  "reports": { "momHeaders": [], "momData": [], "flash": [] },
  "units": {
    "Hitech City": {
      "ruleInput": {
        "window": "…",
        "billed": 0,
        "captured": 0,
        "advisedN": 0,
        "trackedAdmits": 0,
        "hisAdmits": 0,
        "convPct": 0,
        "opipWithER": 0,
        "pipelineOpenN": 0,
        "pipelineValueL": 0,
        "pipelineWindowN": 0,
        "ageBuckets": [],
        "estimateYes": 0,
        "challenges": [],
        "pockets": [],
        "deptConv": [],
        "reconCapNotBilled": { "n": 0, "valueL": 0 },
        "reconBilledNotCap": { "n": 0 },
        "overCaptureRows": [],
        "complianceSeries": [],
        "complianceLabels": [],
        "advIPSeries": [],
        "lost": { "n": 0, "valueL": 0, "byDeptSample": [] },
        "moveHospitalN": 0,
        "slmReport": [],
        "inorganicShare": 0,
        "fuPerConv": 1,
        "neverAttSeriesPct": [],
        "neverAttN": 0,
        "neverAttTotal": 0,
        "neverAttERShare": 0,
        "leadSourceBlank": false,
        "services": null,
        "incentiveConfigured": false
      },
      "matrix": {
        "compliance": { "op": 0, "adv": 0 },
        "opct": { "op": 0, "adv": 0 }
      },
      "staleLeads": []
    }
  },
  "scopes": {
    "Hyderabad Central": { "kpiSeries": { "compliance": [0] } },
    "Group": { "kpiSeries": {} }
  },
  "config": {
    "engine": {},
    "statusBands": { "on": 95, "watch": 80 },
    "diagCfg": {},
    "matrixBudgets": {},
    "admPctTarget": 0.3,
    "revTargetMult": 1.15
  },
  "settings": { "users": [], "exceptions": {}, "octaConvViews": {} },
  "doctor": null
}
```

Companion endpoints: `GET /uat/auth/session` (given), `GET /uat/octa/drill/{recon|lost|neverCalled|pipeline|calls|converted}?unit=&from=&to=&page=` (patient rows), `GET /uat/octa/doctor?name=`, `POST /uat/octa/actions/email`, `POST /uat/octa/actions/export-audit`, `PUT /uat/octa/settings/{key}`.
