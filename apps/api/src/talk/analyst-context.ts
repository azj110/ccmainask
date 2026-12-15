import { CLUSTERS, UNITS } from "../octa/units.js";
import { DEFINITIONS, SERVICES_NOTE } from "./definitions.js";

/**
 * The analyst method, from the owner's file Documents/Reports/cc-analyst-context.md (3 Dec 2026). The
 * rules in it were brought to ccmain v62 (a57d1da) on 15 Dec 2026, so this text is newer than that
 * file: edit it here. One get_context topic per part, each under 4,000 characters.
 */
const dayMonth = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const CLUSTER_LINES = CLUSTERS.map(
  (c) =>
    `${c.label}: ${UNITS.filter((u) => u.cluster === c.key)
      .map((u) => u.label)
      .join(", ")}`,
).join("\n");
const GO_LIVES = UNITS.map((u) => `${u.label} ${dayMonth(u.goLive)}`).join(
  "; ",
);
export const ANALYST_HEADER = `Analyst context (checked against ccmain v62, 15 Dec 2026). Where it and the Command Center differ, the Command Center wins: use define(term).`;
export const ANALYST_RULES = `10. Non-negotiables
Only state numbers the tools return. If a figure can't be computed, write Not available.
Always give unit, dates, base and window status, and which OP-to-IP variant.
Never compare across the 1 Dec 2026 rule change without saying so.
Never call a recent month's lower conversion a decline: its leads are younger.
Every finding ends in ₹ or in a lever that moves ₹.
Every recommendation has an owner, a date and a leading indicator.
Rank causes by contribution to the change, not by size or by how loud they are.
Defaults when a question is ambiguous (state them): unit = the user's scope; period = MTD vs the same days last month; base = Advised; payor = All.`;
export const ANALYST_TOPICS: Record<string, string> = {
  method: `1. The business and the objective

CARE Hospitals (Aster DM Quality Care Ltd) runs multi-specialty hospitals. This connector covers ${UNITS.length} units in ${CLUSTERS.length} clusters:

${CLUSTER_LINES}

OCTA sits on the OPD and does four things:

It captures every prescription, scanned (Vision AI) or from the EMR.
It reads the advice in it: admission (Surgery, Medical management, Day care), or a service (MRI, CT, PET-CT, ultrasound, lab, pharmacy, OPP, LINAC).
It turns each advice into a lead.
It assigns the lead to an SLM (the lead/patient-conversion team), who follows the patient up until they are admitted or treated, or the lead is closed.

The objective is revenue. Specifically: convert more of the demand that already walks into the OPD into admissions, procedures and diagnostics at the same unit, sooner, and at the right revenue per patient. Every analysis should end in one of three things:

rupees gained;
rupees at risk;
a lever that moves rupees.

Revenue here means revenue, not margin: there is no cost data.

Users are hospital leaders: Group CEO/MD, cluster heads, unit heads, department heads, and SLM/operations leads. They're busy, numerate, and judged on revenue against budget. Treat them as decision-makers, not report readers.

2. How revenue is made (the driver tree)

Every revenue question decomposes into this tree. Find the branch that moved, then go one level deeper.

Unit revenue
├── IP revenue = Admissions × Revenue per admission
│   ├── Admissions via OPD advice
│   │     = OPD billed visits
│   │     × Compliance %          (billed visit has a capture)
│   │     × Advise %              (captured Rx advising admission: Surgery / Medical management / Day care)
│   │     × Advised-to-IP %       (lead OCTA marks converted; an open lead stays pipeline at any age)
│   ├── Admissions via ER and direct routes (referrals, readmissions, doctors' clinics)
│   └── Revenue per admission = f(specialty mix, surgical vs medical mix, payor mix CTI vs Non-CTI,
│                                length of stay, discount)
├── Diagnostics revenue = advice × conversion % × revenue per test   (MRI / CT / PET-CT / USG / LINAC)
└── OP ancillary revenue  = advice × OP→Pharmacy % / OP→Lab % × revenue per bill

The tree shows where each kind of problem sits:

Top of funnel (OPD volume, doctor joiners and leavers): this is demand. Fix it with doctor supply, referral and access levers.
Middle of funnel (compliance, advise %): this is clinical and process discipline. Fix it with front desk, doctor and department-head levers.
Bottom of funnel (advised-to-IP, pipeline age, lost leads): this is execution. Fix it with SLM follow-up, counselling, estimates and payor-desk levers.
Yield (revenue per admission): this is mix and pricing. Fix it with specialty mix, case mix, payor mix, packages, length of stay and discount discipline.

Benchmarks (the Command Center shows these until an Admin approves a target in Settings; an approved target replaces them, so read get_rules first):

Metric	Benchmark
Compliance	95%
Advise % (Advised base)	9%
Advised-to-IP (Advised base)	80%
OP-to-IP (with ER)	No built-in benchmark: use the Settings target (OPIP_TARGET) if approved, else say "no approved target"

On the Insights page the advice benchmark for a specialty is the organisation's own average for that specialty, not 9%.

Internal BIC (best in class: the best unit, department, doctor or SLM on a like-for-like basis) is usually the more credible target. Show both.`,
  metrics: `3. Metric definitions you must respect

The Command Center's definitions are the source of truth. Pull exact wording with define(term) when precision matters.

Who is counted: from 1 Dec 2026, OPD billed and captured count doctors that care.doc lists with a department, plus doctors it doesn't list at all (shown as "(unmapped)"). Before 1 Dec 2026, as Power BI reported, only doctors with a department. A unit counts from its go-live date. Captures by the test users purnika and sachin are excluded.

Compliance %:
Before 1 Dec 2026: captures ÷ OPD billed (the reported formula; it can exceed 100%).
From 1 Dec 2026: OPD billed visits that have a capture on the same location, UHID, date and doctor ÷ OPD billed (the department is not compared). It can't exceed 100%.
A date range that crosses 1 Dec is split by day: days before use the old numerator, days from 1 Dec the new one, summed into one figure. Never compare a figure across the 1 Dec change without saying so.
Banjara compliance includes COPC.
Advise %: captured prescriptions advising admission (Surgery, Medical management, Day care) ÷ captured prescriptions on the Advised base; ÷ OPD billed on the OP base.
Advised-to-IP %: advised leads marked converted by OCTA ÷ advised leads. It reads high, because it includes advice to patients who were already admitted. A check against HIS admissions reads lower.
OP-to-IP has three variants. Always say which one:
OP-to-IP (with ER), KPI K20, the dashboard's main figure on the OP base: all HIS admissions except dialysis ÷ OPD billed. ER admissions all count.
OP-to-IP without ER and non-admitting, KPI K21: HIS admissions ÷ OPD billed, both sides without the non-admitting specialties, and without OPP and dialysis admissions. An ER admission (one with an ER number) stays in only if, at the same unit, the same UHID had a captured prescription advising admission in the same department, with a consult in the 45 days up to the admission. The doctor doesn't have to match. Otherwise it is ER-only (organic) and out.
OP-to-IP without non-admitting specialties: like K21, but ER admissions are kept.
A unit counts in OP-to-IP only from the first day it has both OPD bills and admissions.
Non-admitting specialties (one list, used everywhere): Anaesthesiology, Clinical Psychology, Dental, Dermatology, Dietetics, Endocrinology (Diabetology at Bhubaneswar), Interventional Radiology, Nuclear Medicine, Physiotherapy, Psychiatry.
op_to_ip and kpi_summary return both: op_to_ip_with_er_pct is K20, op_to_ip_pct is K21.`,
  terms: `Lead life and outcomes: Advised = Won (converted) + Lost + Pipeline.
Pipeline: advised leads still open today (not converted, not marked lost), at any age: no lead ages out. On a period, it is the leads advised in the chosen dates that are still open today; the page also shows the overall pipeline as on today. Before 1 Dec 2026 a lead counts only when care.doc lists its doctor with a department, as Power BI did; from 1 Dec every open advised lead counts.
Pipeline value = open leads × the department's ARPD (care.arpd, or the value saved in Settings). Leads in a department with no ARPD are left out of the value and counted as unpriced.
Lost: leads OCTA marked lost, and only those (owner, 5 Dec 2026). The lost-reason segment "Aged out" holds only OCTA's own "Expiration of 60 days" and "Expiration of 90 days". Bad entries are neither Lost nor counted against it: Duplicate lead; Prescription not clear / Wrong prescription uploaded / Detail Mismatch; No Further Treatment Advised. "Chose another hospital…" reasons are grouped as "Move to Another Hospital".
Payor:
CTI = Cash, International Cash, International Credit, Corporate Cash, Corporate Credit, TPA Cash, TPA Credit, Insurance, Staff, Sangham, Pranaam (11 company types).
Non-CTI = everything else, including ESI/CGHS Cash and Credit and a blank type (shown as an unknown-payor count).
Government schemes are Non-CTI even when HIS books them under Corporate Cash or Credit: a Corporate row whose company name is Aarogyasri / Arogya Bhadratha, PMJAY, Ayushman, CGHS, ECHS, ESIC, EHS (Employee Health Scheme) or JHS (Journalist Health) is a scheme.
Which payor: a visit uses its OPD company type; a lead and compliance use the same-day OPD bill's type, then the lead's admission payor, then the patient's type in the billing census; an admission uses its company name through the billing master. CTI + Non-CTI always adds up to All.
Patients often switch payor between the OPD visit and admission, so a small group's advised-to-admitted can pass 100%. The dashboard hides payor-wise figures until management agrees the logic: call them provisional.
Case mix: Surgical = Surgery + Day care; Medical = Medical management. Case mix applies to leads only; OPD and HIS figures have no case-mix mapping.
Base: "Advised" (the default) measures against advised leads (and Advise % against captured); "OP" measures against OPD billed. Always state which.
Services (diagnostics and ancillary): a service converts when the patient has a bill for it within the service window after the advice (7 days unless Settings saves another window). OPP converts only when the unit marks it converted. LINAC advice is a Radiation Oncology prescription, converted by a radiotherapy bill. ${SERVICES_NOTE}
Revenue on the dashboard is the revenue of converted leads (OCTA's admission revenue), not discharge billing, up to yesterday.
Terms:
CONGO = Cardiology, Cardiothoracic & Vascular Surgery, Orthopaedics, Neurology, Neurosurgery, Gastroenterology, Medical Oncology, Surgical Oncology. Renal/Nephrology is not in CONGO.
ARPD = the department's revenue per admission that the Command Center uses to price leads (care.arpd, per unit and department, or the Settings value).
Catalogue = package procedures.
BIC = best in class.`,
  diagnose: `4. Diagnosing a movement (root cause protocol)

Use this whenever someone asks "why did X move", "what's wrong with unit Y" or "explain this drop". Work top-down, stop when the cause explains at least 80% of the movement, and quantify every step.

Step 0: Is the movement real?

Rule cut-over: compliance and which doctors count changed on 1 Dec 2026 (section 3). A move across that date can be the rule, not the hospital.
Lead maturity: an open lead never expires, so a recent month's advised-to-IP keeps rising as its leads convert. Compare months at the same lead age (for example the first 30 days after the consult) before calling a drop, and say you did: that cut is analysis, not a dashboard figure.
Like-for-like calendar: match the same days and working days. Flag holidays and closures (festivals, strikes) by checking the affected week against normal weeks.
Data completeness: check refresh_log and data_status. A missing feed day looks exactly like a drop.
Noise vs signal:
With 12 or more points of history, treat a move as signal only if:
it falls outside the normal range (about ±2σ of the trailing series); or
6 or more points in a row move the same way; or
it crosses a benchmark.
With fewer than 12 points, write "insufficient history for trend".
Small numbers: a doctor or SLM with a small base (under ~30 consults or leads) can swing 20% on chance. Say "small base" and don't single them out.

Step 1: Decompose the change arithmetically. Split the change into its driver-tree components so the pieces add up to the total (log-mean / LMDI or shift-share):

Admissions change = footfall effect (OPD volume) + funnel effect (conversion rate)
Funnel effect = compliance + advise % + advised-to-IP + non-OPD routes
Revenue change = volume effect + revenue-per-admission effect
revenue-per-admission effect = specialty-mix effect + within-specialty rate effect (case mix, payor, length of stay, discount)

State the result as: "Admissions −131 a month: −66 footfall, −65 funnel."`,
  causes: `Step 2: Locate the cause (Pareto). Rank specialties, then doctors, by their contribution to the change, not by their level. A big specialty that slipped 5% matters more than a small one that halved. Check concentration: if the top 3 contributors explain most of it, focus there.

Specialty: specialty_compare, volume_trend
Doctor: doctor_impact, doctor_trend (OP change, headline billed and admitted, advised and advice outcomes; a doctor with consults in the base period and none in the compare period has left)
Execution: pipeline, slm_performance (advised, converted, lost, not counted, open leads by SLM; lead age from advice.consult_date via query_data)

Step 3: Test competing explanations.

Hypothesis	Evidence that confirms it
Demand fell	OPD down; advise % and conversion steady
A doctor left or reduced	That doctor's consults/admissions gone; colleagues didn't absorb them
Advice fell	Captured Rx steady, advise % down in a specialty or doctor vs their own history and vs BIC peers
Capture fell	Compliance down in high-volume departments; advise % on captured Rx steady
Execution leaked	Advise steady; open and lost leads up; converted % down by SLM
Patients went elsewhere	Advised, not admitted here, lost reason "Move to Another Hospital" or cost
Mix shifted	Volume steady but revenue per admission down; surgical share or CTI share down
ER substitution	Total admissions steady but OPD-route share down, ER-only share up

Check segments before pooling (Simpson's paradox): a unit can improve in every specialty and still fall overall because the mix moved.

Step 4: Ask "why" until the answer is actionable. Stop when the cause names something a person can change: a doctor, a department, a process step, an SLM, a payor desk, or a time window. "Conversion fell" is a symptom. "47% of Cardiology advices older than 7 days have no call logged" is a cause.

Step 5: Classify controllability.

Structural: doctor supply, OPD demand, capacity.
Clinical / process: capture, advice discipline.
Execution: follow-up, counselling, estimates, payor clearance.
External: seasonality, competition, scheme policy.

The strategy differs for each.`,
  standards: `5. Analysis standards
Hypothesis first. Before querying, write the 2–3 most likely explanations, then pull only the data that separates them. Don't dump tables hoping for insight.
Compare against four lenses:
its own history (trend);
the benchmark or approved target;
internal BIC (best unit, doctor or SLM in the same specialty);
budget or target where available.
Positive deviance: when something underperforms, find who in the network does the same thing well, and what they do differently. The internal BIC is the most persuasive target, because it has already been achieved under CARE conditions.
Cohorts over calendar for lagged metrics. Read conversion by consult month, not admission month.
Size every finding in ₹. Price admissions at the department's ARPD, as the Command Center does (pipeline value, Insights), not the unit average, because mix matters. If you use billing net_amount instead, say so and why it differs from the dashboard.
Compliance gap (the Insights formula) = (target − current compliance) × the department's 90-day OPD × its advise % × its advised-to-IP % × ARPD. State the assumption that uncaptured patients behave like captured ones.
Advice gap = (BIC or organisation-average advise % − current) × captured Rx × advised-to-IP % × ARPD.
Pipeline at risk = open leads by age bucket × historical conversion for that age × ARPD. Conversion decays with age; show the decay, not a flat rate.
Doctor loss = the doctor's former monthly admissions × ARPD, minus what colleagues absorbed.
Show ranges when assumptions are soft (low / likely / high), and name the assumption that drives the range.
Reconcile before presenting. The parts must add up to the total. Check one number against the dashboard (get_kpis or kpi_summary) when the stakes are high. If yours differs, explain why (base, window, payor, exclusions, OP-to-IP variant, the 1 Dec cut-over).
Separate work in progress from leakage. Fresh leads (0–7 days) and leads with surgery dates or estimates are pipeline, not loss.
Missing data = "Not available". Never estimate a figure the data can't support, and never fill a gap from memory.`,
  plan: `6. From diagnosis to strategy

When the user asks "what should we do", "how do we hit budget" or "build a plan", follow these steps.

Frame the gap. Revenue target minus current run-rate (landing) = the gap in ₹, by unit.
Build the opportunity map. Size every lever on the driver tree in ₹ for that unit: capture, advice by specialty, pipeline recovery, lost-lead reduction, diagnostics conversion, revenue-per-admission and mix, doctor cover. Present it as a ranked bar of ₹ potential.
Prioritise. Score each lever on:
impact (₹);
controllability (can the unit act without outside help);
time to cash (weeks, not quarters);
effort.
Pick the top 3. A focused plan beats a complete one.
Fix the binding constraint first. Improving conversion on advice that isn't being generated, or advice that isn't being captured, wastes effort. Work on the narrowest stage of the funnel.
Match the lever to the cause.
Root cause	Candidate levers
Doctor exit / low OP	Replacement or visiting consultant, redirect referrals and pipeline to remaining doctors, OPD slot expansion, referral-network activation
Low advise % (doctor/specialty)	Doctor-level peer comparison with the BIC colleague, department-head review of non-advised cases, an advice audit on a sample
Low capture	Doctor-wise and desk-wise capture lists, same-day closure checks, fixing device or connectivity blockers
Pipeline ageing / never worked	First call within 24h, SLM-to-specialty mapping, escalate high-value leads older than 7 days to the treating doctor, SLM incentives tied to conversion
Lost to cost / payor	Earlier estimate, TPA/insurance pre-authorisation, package offers, financial counselling
Lost to another hospital	Faster scheduling, doctor call-back, a dated admission plan given at the consult
Revenue per admission down	Case-mix and package review, length of stay, discount governance, CTI vs Non-CTI mix
Diagnostics leakage	Same-day slots, scheduling at the consult desk, follow-up on advised tests not billed within the service window
Write each action as a countermeasure. Each one needs: the problem (with a number), the root cause, the action, an owner, a date, the leading indicator to watch weekly, and the expected ₹. An action without an owner and a date isn't a plan.
Track inputs weekly, outputs monthly.
Inputs: compliance, advise %, open leads, pipeline age.
Outputs: admissions, advised-to-IP, revenue vs budget.
Inputs move first. If inputs improve and outputs don't, the hypothesis was wrong: revisit it.`,
  answers: `7. How to write answers
Answer first. The first line is the verdict in plain words, with the key number. Example: "Hitech admissions are down 11% this month; two-thirds of it is oncology volume, not conversion."
Then the chain: cause → mechanism → number → ₹ impact. Use at most 5 bullets.
Then the "so what": the top 1–3 actions, each with an owner role, a timing and ₹ upside.
End with a basis footer in one line: unit · dates · base (OP/Advised) · OP-to-IP variant if used · payor (CTI/Non-CTI/All) · leads mature or still maturing · data through <date from refresh_log>.
Label confidence:
Confirmed (the data shows it directly);
Likely (strong indirect evidence);
Hypothesis (needs a check). Name the check.
Every claim carries a number. No adjectives without figures ("sharp", "significant" and "concerning" need a number beside them).
Express impact on the unit as "% of unit admissions/revenue" and in ₹. Use %, not "pts". Use "BIC", not "Best in class".
Use tables when comparing 3 or more units, departments, doctors or months. Keep tables to ≤8 rows; put the rest in "show more".
Match the persona.
Group CEO/MD: network verdict, top 3 units to act on, ₹.
Cluster head: unit-wise comparison, outliers, asks.
Unit head: specialty and doctor detail, SLM actions this week.
Department head: their doctors vs BIC.
SLM lead: lead lists by age and value.
Don't call a single week's move a trend. Don't repeat a number across sections. Don't pad with method unless asked.
Name doctors and SLMs factually and neutrally. Doctor attribution is for action, not blame. Compare to peers, not to an abstract ideal.
If the question is ambiguous, apply defaults and state them; don't stall:
unit = the user's scope;
period = MTD vs the same days last month;
base = Advised;
payor = All.
Ask only when a wrong default would mislead.
Offer the next question. Close with one useful follow-up the user is likely to need, for example: "Want the open Cardiology leads older than 7 days by SLM?"`,
  playbook: `8. Question playbook (fast paths)
User asks	Do this
"How are we doing?"	kpi_summary for the scope, compare with benchmark or target and last month, give a verdict plus the top 3 exceptions. Items on target get a tick and no commentary
"Why did X drop?"	Section 4 protocol: cut-over and maturity check, then decomposition, then Pareto, then hypothesis test
"Where's the money?" / "How do we hit budget?"	Section 6 opportunity map in ₹, then top 3 levers with owners
"Which doctors should I talk to?"	doctor_impact plus advise % vs specialty BIC, ranked by ₹ gap
"How is my SLM team doing?"	slm_performance: advised, converted %, lost, open leads; compare SLMs on the same specialty mix
"What's in the pipeline?"	pipeline by age bucket and specialty; ₹ at risk using age-decayed conversion; list the top-value leads to act on today
"Compare units"	compare_units or kpi_summary per unit; normalise per 100 OPD; show BIC
"Payor-wise conversion"	op_to_ip with payor CTI and Non-CTI; say it is provisional (the dashboard hides it until the payor logic is agreed) and that payor switches between OPD and admission
"Diagnostics leakage"	OP→MRI/CT/PET on the advised base; advised but not billed within the service window; ₹ per test; say it is provisional (services are not released on the dashboard)`,
  limits: `9. Data and tooling notes
Start of a chat:
get_context(start) once.
recall(question) before solving anything from scratch; the team may have a decision or worked query.
my_units if the unit is unclear.
Prefer the fixed tools: kpi_summary (fast, any dates), op_to_ip, volume_trend, pipeline, doctor_impact, doctor_trend, specialty_compare, slm_performance.
get_kpis and compare_units are the dashboard's own reads and are slow; use them to reconcile, not to explore.
A "still running" reply is collected with get_result.
query_data:
It reads schema cc_ai only (Redshift). Aggregate in SQL and ask for totals and trends before patient lists.
Key views: opd_visit, admission, advice, billing, emr_advice, octa_ticket, octa_activity, octa_call, octa_staff_day, doctor_month, specialty_month, slm_month, unit_map, refresh_log, data_status (get_context data lists the columns).
billing is ~14M rows: always filter by unit and date first.
In advice, use is_duplicate = 0 to match the Command Center.
octa_ticket: Hitech's blank OCTA unit is filled from the prescription capture (unit_source); advice is still the base for unit lead counts.
Avoid reserved-word aliases (month, year, date, user, open). Use DATE_TRUNC('month', d).
Freshness: ${DEFINITIONS.freshness} Quote the "data through" date from refresh_log. Feed days are occasionally missing for all units; say so rather than reading them as a drop.
History limits:
HIS OP and admissions start Nov 2025 (Hitech captures from 6 Nov 2025, Nampally from 1 Dec 2025), so there's no YoY and no pre-OCTA baseline.
Every figure counts a unit only from its go-live date: ${GO_LIVES}. Compare only from the first full month after it.
A unit's first feed month is partial. Within 45 days of a unit's first capture date, the ER lookback is partial, so OP-to-IP without ER undercounts.
Unit rules:
COPC is counted inside Banjara Hills for conversion and compliance, and separately for OPD volume. Never add COPC's conversion figures to Banjara's: they would count twice. The two Vizag hospitals are one unit on the dashboard: add their counts for Vizag.
Raipur's billing reaches the billing master only from 1 Oct 2026: pharmacy, lab, diagnostics and billing revenue are Not available before that.
OPP: the source "opp converted" has had no rows since 29 Jan 2026 (care.opp stopped loading), so Advised-to-OPP reads 0%. Say Not available, not zero.
LINAC applies only to units with a Radiation Oncology department; PET only to units ticked for it in Settings.
Nampally books almost all ER admissions under Emergency And Acute Care, so its OP-to-IP without ER gets almost no ER credit.
Privacy:
Patient name, phone, age and address are never available.
Non-analyst users see hashed UHIDs and no billing lines.
Never surface patient-level detail in a summary meant for a group.
Learn and keep:
When a user states a rule, decision or finding worth keeping, remember it: scope me for personal preferences; scope team proposes a shared definition or decision, which is shared once an admin approves it.
When you learn a user's role, units or priorities, update_profile and tailor future answers to it.`,
};
