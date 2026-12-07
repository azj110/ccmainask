/**
 * The journey engine's settings (lane am-journey-engine). Owner decision 2026-12-07: every number, time, list
 * and switch is a versioned setting with a best-practice default. These are spread into
 * JOURNEY_SETTING_DEFINITIONS (marked block in ../settings-defs.ts), so the settings service registers them and
 * `journeySetting` / `journeyNumber` / `journeyWords` read them with their best practice.
 *
 * No imports but the contract type, so ../settings-defs.ts can import this file without a cycle.
 */
import type { SettingDefinition } from "../../contracts.js";

const SWITCH = { kind: "enum", values: ["on", "off"] } as const;

export const ENGINE_KEYS = {
  replyWindowHours: "journeys.reply_window_hours",
  quietFrom: "journeys.quiet_from_hour",
  quietTo: "journeys.quiet_to_hour",
  replyQuietExemptMinutes: "journeys.reply_quiet_exempt_minutes",
  capDay: "journeys.max_new_per_patient_day",
  capWeek: "journeys.max_new_per_patient_week",
  maxLengthDays: "journeys.max_length_days",
  maxSteps: "journeys.max_steps",
  holdoutPct: "journeys.holdout_pct",
  maxAudience: "journeys.max_audience_per_approval",
  launchTolerancePct: "journeys.launch_tolerance_pct",
  requireTest: "journeys.require_test_before_approval",
  testIds: "journeys.test_patient_ids",
  testWaitMinutes: "journeys.test_wait_minutes",
  pauseOptOutPct: "journeys.auto_pause_opt_out_pct",
  pauseFailurePct: "journeys.auto_pause_failure_pct",
  pauseMinSends: "journeys.auto_pause_min_sends",
  stuckGraceHours: "journeys.stuck_grace_hours",
  handoffDueHours: "journeys.handoff_due_hours",
  emergencyWords: "journeys.emergency_words",
  emergencyNumber: "journeys.emergency_number",
  holdingLine: "journeys.holding_line",
  intentCall: "journeys.intent_words.wants_call",
  intentCost: "journeys.intent_words.cost_question",
  intentTreated: "journeys.intent_words.already_treated",
  intentStop: "journeys.intent_words.stop",
  clinicalReplyWords: "journeys.clinical_reply_words",
  blockedClinical: "journeys.blocked_clinical_words",
  blockedAdvice: "journeys.blocked_advice_phrases",
  runnerBatch: "journeys.runner_batch",
  templateCostPaise: "journeys.template_cost_paise",
  triggerEnrol: "journeys.trigger_enrolment",
  dailyHour: "journeys.daily_pass_hour",
  // --- am-journey-gaps ---
  resultsMinGroup: "journeys.results_min_group",
  clinicalReview: "journeys.clinical_review",
  templatePrefix: "journeys.patient_template_prefix",
  weeklyDays: "journeys.weekly_review_days",
  // --- end am-journey-gaps ---
} as const;

const int = (min: number, max: number) => ({ kind: "int", min, max }) as const;
const words = (max: number) => ({ kind: "words", max }) as const;

/** The fixed holding lines a patient may get (approved wording; the setting picks one). */
export const HOLDING_LINES = {
  team_will_call:
    "Thank you for your message. A member of our team will call you soon.",
  team_will_reply:
    "Thank you for your message. A member of our team will reply to you soon.",
} as const;

export const ENGINE_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: ENGINE_KEYS.replyWindowHours,
    level: "group",
    description:
      "Hours after a patient's own message in which a step goes as free text; outside it a step needs its template (WhatsApp's window is 24).",
    allowed: int(1, 24),
    bestPractice: 24,
  },
  {
    key: ENGINE_KEYS.quietFrom,
    level: "group",
    description:
      "IST hour patient journey messages stop for the night; a step due then waits until the quiet hours end.",
    allowed: { kind: "hours", min: 17, max: 23 },
    bestPractice: 21,
  },
  {
    key: ENGINE_KEYS.quietTo,
    level: "group",
    description: "IST hour patient journey messages may start again.",
    allowed: { kind: "hours", min: 5, max: 12 },
    bestPractice: 9,
  },
  {
    key: ENGINE_KEYS.replyQuietExemptMinutes,
    level: "group",
    description:
      "Minutes after a patient's own message in which the next step may go even in quiet hours (they are writing, so they are awake). 0 = never.",
    allowed: int(0, 240),
    bestPractice: 30,
  },
  {
    key: ENGINE_KEYS.capDay,
    level: "group",
    description:
      "Most template messages (new conversations) one patient gets in an IST day across every journey; more wait for the next day.",
    allowed: int(1, 5),
    bestPractice: 1,
  },
  {
    key: ENGINE_KEYS.capWeek,
    level: "group",
    description:
      "Most template messages one patient gets in seven days across every journey; more wait.",
    allowed: int(1, 14),
    bestPractice: 3,
  },
  {
    key: ENGINE_KEYS.maxLengthDays,
    level: "group",
    description:
      "Longest a journey may run for one patient, adding its waits along the longest path.",
    allowed: int(1, 120),
    bestPractice: 30,
  },
  {
    key: ENGINE_KEYS.maxSteps,
    level: "group",
    description: "Most steps a journey may have.",
    allowed: int(3, 60),
    bestPractice: 25,
  },
  {
    key: ENGINE_KEYS.holdoutPct,
    level: "group",
    description:
      "Percent of a journey's audience held out at launch (sent nothing), so results compare the two groups.",
    allowed: int(0, 50),
    bestPractice: 10,
  },
  {
    key: ENGINE_KEYS.maxAudience,
    level: "group",
    description:
      "Largest audience one approval may cover; a bigger one is refused and must be split.",
    allowed: int(10, 200000),
    bestPractice: 5000,
  },
  {
    key: ENGINE_KEYS.launchTolerancePct,
    level: "group",
    description:
      "Percent the audience may grow between approval and launch; beyond it the journey needs approval again.",
    allowed: int(0, 50),
    bestPractice: 10,
  },
  {
    key: ENGINE_KEYS.requireTest,
    level: "group",
    description:
      "Whether a journey version must have a test run on the test numbers before it can be approved.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: ENGINE_KEYS.testIds,
    level: "group",
    description:
      "Patient IDs of the registered test contacts in OCTA's WhatsApp integration (IDs only; the numbers stay in OCTA). A test run sends only to these; none until they are registered.",
    allowed: words(20),
    bestPractice: "none",
  },
  {
    key: ENGINE_KEYS.testWaitMinutes,
    level: "group",
    description:
      "Minutes every wait lasts in a test run, so a test walks the whole journey quickly.",
    allowed: int(1, 120),
    bestPractice: 2,
  },
  {
    key: ENGINE_KEYS.pauseOptOutPct,
    level: "group",
    description:
      "Opt-out rate (percent of patients messaged) above which a live journey pauses itself and tells its owner and approver.",
    allowed: int(1, 50),
    bestPractice: 5,
  },
  {
    key: ENGINE_KEYS.pauseFailurePct,
    level: "group",
    description:
      "Send failure rate (percent of messages tried) above which a live journey pauses itself.",
    allowed: int(1, 90),
    bestPractice: 15,
  },
  {
    key: ENGINE_KEYS.pauseMinSends,
    level: "group",
    description:
      "Fewest messages tried before the auto-pause rates are judged (small numbers swing).",
    allowed: int(5, 5000),
    bestPractice: 20,
  },
  {
    key: ENGINE_KEYS.stuckGraceHours,
    level: "group",
    description:
      "Hours a patient's next step may be overdue before the daily stuck check lists them for the owner.",
    allowed: int(1, 72),
    bestPractice: 6,
  },
  {
    key: ENGINE_KEYS.handoffDueHours,
    level: "group",
    description:
      "Hours an SLM has to act on a journey hand-off: the call task's due day (PRD: 24).",
    allowed: int(4, 72),
    bestPractice: 24,
  },
  {
    key: ENGINE_KEYS.emergencyWords,
    level: "group",
    description:
      "Words in a patient's reply that suggest an emergency: the hospital's number goes at once and an urgent hand-off is raised.",
    allowed: words(60),
    bestPractice:
      "emergency,ambulance,chest pain,cant breathe,cannot breathe,breathless,unconscious,heavy bleeding,heart attack,stroke,fainted,collapsed,suicide,accident,seizure,fits",
  },
  {
    key: ENGINE_KEYS.emergencyNumber,
    level: "unit",
    description:
      "The number a patient is sent when their reply suggests an emergency (the hospital's emergency line; 108 until set).",
    allowed: words(1),
    bestPractice: "108",
  },
  {
    key: ENGINE_KEYS.holdingLine,
    level: "group",
    description:
      "The fixed line a patient gets when an unclear or clinical reply goes to a person.",
    allowed: { kind: "enum", values: Object.keys(HOLDING_LINES) },
    bestPractice: "team_will_call",
  },
  {
    key: ENGINE_KEYS.intentCall,
    level: "group",
    description: "Phrases that mean the patient wants a call.",
    allowed: words(40),
    bestPractice:
      "call me,call,callback,call back,please call,talk,speak,contact me,phone me",
  },
  {
    key: ENGINE_KEYS.intentCost,
    level: "group",
    description: "Phrases that mean a cost question.",
    allowed: words(40),
    bestPractice:
      "cost,price,charges,charge,how much,estimate,fees,fee,package,insurance,cashless,bill",
  },
  {
    key: ENGINE_KEYS.intentTreated,
    level: "group",
    description: "Phrases that mean the patient was already treated.",
    allowed: words(40),
    bestPractice:
      "already done,already treated,done already,treated elsewhere,another hospital,other hospital,already admitted,got it done",
  },
  {
    key: ENGINE_KEYS.intentStop,
    level: "group",
    description:
      "Phrases that decline this journey (the patient leaves it; an opt-out from every journey needs the opt-out words).",
    allowed: words(40),
    bestPractice:
      "not interested,no thanks,no thank you,dont message,do not message,no need,not required,leave me",
  },
  {
    key: ENGINE_KEYS.clinicalReplyWords,
    level: "group",
    description:
      "Words that make a reply clinical: it goes to a person with the holding line, never answered automatically.",
    allowed: words(60),
    bestPractice:
      "pain,fever,medicine,tablet,dose,report,scan,bleeding,swelling,side effect,infection,vomiting,symptom,breathing",
  },
  {
    key: ENGINE_KEYS.blockedClinical,
    level: "group",
    description:
      "Diagnoses and procedures no journey message may name (whole words or phrases, any case).",
    allowed: words(120),
    bestPractice:
      "cancer,tumour,tumor,diabetes,hiv,stroke,heart attack,surgery,operation,bypass,angioplasty,angiography,stent,chemotherapy,chemo,radiation,dialysis,transplant,biopsy,cabg,knee replacement,hip replacement,hernia,appendix,cataract,kidney stone,tuberculosis,hepatitis,pregnancy,ivf",
  },
  {
    key: ENGINE_KEYS.blockedAdvice,
    level: "group",
    description:
      "Phrases that give medical advice; no journey message may contain one.",
    allowed: words(80),
    bestPractice:
      "you should take,stop taking,start taking,take your medicine,take medicine,increase dose,reduce dose,do not eat,avoid eating,you must,you need surgery,you need treatment,dosage,prescription,self medicate,no need to worry",
  },
  {
    key: ENGINE_KEYS.runnerBatch,
    level: "group",
    description:
      "Most patients' due steps one run of the step runner handles (the rest go on the next run).",
    allowed: int(50, 20000),
    bestPractice: 2000,
  },
  {
    key: ENGINE_KEYS.templateCostPaise,
    level: "group",
    description:
      "Cost of one template conversation in paise, for the approval's cost estimate (Meta's marketing rate for India).",
    allowed: int(0, 10000),
    bestPractice: 88,
  },
  {
    key: ENGINE_KEYS.triggerEnrol,
    level: "group",
    description:
      "Whether a live trigger journey adds newly qualifying patients once a day after the morning refresh.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: ENGINE_KEYS.dailyHour,
    level: "group",
    description:
      "IST hour from which the daily pass runs (converted patients leave, the stuck check, trigger enrolment): after the morning refresh and feed check.",
    allowed: { kind: "hours", min: 6, max: 18 },
    bestPractice: 11,
  },
  // --- am-journey-gaps --- monitoring, templates and the clinical lead's review (C-J5, Flow 3.6)
  {
    key: ENGINE_KEYS.resultsMinGroup,
    level: "group",
    description:
      "Fewest patients a group (messaged or holdout) needs before results compare it; smaller groups show too few to compare.",
    allowed: int(5, 5000),
    bestPractice: 30,
  },
  {
    key: ENGINE_KEYS.clinicalReview,
    level: "group",
    description:
      "Whether a journey whose audience names specialties (a clinical cohort) needs a clinical lead or medical director to review its wording once before approval and launch.",
    allowed: SWITCH,
    bestPractice: "on",
  },
  {
    key: ENGINE_KEYS.templatePrefix,
    level: "group",
    description:
      "The word every template for the patient number starts its Meta name with, before an underscore (patient_reminder); the journey templates page lists these. Staff templates have their own.",
    allowed: words(1),
    bestPractice: "patient",
  },
  {
    key: ENGINE_KEYS.weeklyDays,
    level: "group",
    description:
      "Days the weekly journey review looks back over (reach, replies, opt-outs, hand-offs).",
    allowed: int(1, 31),
    bestPractice: 7,
  },
  // --- end am-journey-gaps ---
];
