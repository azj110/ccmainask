/**
 * Ready-made journeys (lane am-journey-gaps): playbook F5 to F11 (docs/action-mcp/04-playbook.md) as journey
 * specs a Unit Head or Claude starts from. Each is a normal spec: it is drafted, validated, tested and approved
 * like any other, and nothing in it reaches a patient until then.
 *
 * - Wording is general (no diagnosis, procedure or advice) and English; the opening and every message that may
 *   come after the reply window use the approved patient templates now in UAT (patient_*). Each takes {{unit}};
 *   some take {{date}}. The fields are read from the templates store when it answers (`fields`), else the ones
 *   declared here.
 * - Button labels follow the template's own quick replies when the store has them (same order), so a tap comes
 *   back as the button the spec waits for.
 * - The appointment reminder (F9) needs a booked admission or procedure date that the audience data does not
 *   have, so it is listed as not available, with what is missing. It is never drafted.
 */
import type { AudienceDefinition } from "../audience.js";
import type { JourneySpec, Step } from "./model.js";

/** A template as the journey pages and the library see it (no patient data: wording and status only). */
export interface JourneyTemplate {
  metaName: string;
  language: string;
  category: string;
  /** Our status: approved, paused, rejected_by_meta, ... */
  status: string;
  metaStatus: string | null;
  quality: string | null;
  /** Approved by an admin and by Meta, not retired: a journey may send it. */
  sendable: boolean;
  /** The body with its catalogue fields in braces ({{unit}}). */
  body: string;
  fields: string[];
  buttons: { type: string; text: string }[];
}

export interface LibraryInput {
  unitKey: string;
  /** The unit's name as patients know it: the {{unit}} value. */
  unitLabel: string;
  /** The {{date}} value, for a template that takes one (a campaign day). */
  date?: string;
  /** A clinical cohort's specialties (F7). */
  specialties?: string[];
}

export interface LibraryItem {
  id: string;
  playbook: string;
  title: string;
  when: string;
  who: string;
  available: boolean;
  /** What data is missing when not available. */
  missing?: string;
  notes: string[];
  needs: ("date" | "specialties")[];
  templates: string[];
  build: (i: LibraryInput) => JourneySpec;
}

/** The fields each template is declared with here (the store's own list wins when it answers). */
export const DECLARED_FIELDS: Record<string, string[]> = {
  patient_advice_followup: ["unit"],
  patient_callback_offer: ["unit"],
  patient_estimate_ready: ["unit"],
  patient_appointment_reminder: ["unit", "date"],
  patient_reminder: ["unit"],
  patient_final_reminder: ["unit"],
  patient_feedback_request: ["unit"],
  patient_campaign_invitation: ["unit", "date"],
};

type B = [id: string, label: string];
const buttons = (bs: B[]) =>
  bs.map(([id, label]) => ({ id, label: { en: label } }));
const msg = (
  id: string,
  text: string,
  next: string,
  o: { template?: string; buttons?: B[] } = {},
): Step => ({
  id,
  kind: "message",
  text: { en: text },
  ...(o.template ? { template: { name: o.template, params: [] } } : {}),
  ...(o.buttons ? { buttons: buttons(o.buttons) } : {}),
  next,
});
const choice = (
  id: string,
  hours: number,
  options: [string, string][],
  noReply: string,
): Step => ({
  id,
  kind: "choice",
  hours,
  options: options.map(([button, next]) => ({ button, next })),
  noReply,
});
const handoff = (id: string, next: string): Step => ({
  id,
  kind: "handoff",
  next,
});
const end = (
  id: string,
  outcome: Extract<Step, { kind: "closure" }>["outcome"],
): Step => ({
  id,
  kind: "closure",
  outcome,
});

function spec(
  name: string,
  i: LibraryInput,
  audience: AudienceDefinition,
  steps: Step[],
  intents?: JourneySpec["intents"],
): JourneySpec {
  return {
    name,
    unitKeys: [i.unitKey],
    audience,
    languages: ["en"],
    start: steps[0]!.id,
    steps,
    ...(intents ? { intents } : {}),
  };
}

const at = (i: LibraryInput) => `CARE Hospitals, ${i.unitLabel}`;

export const LIBRARY: readonly LibraryItem[] = [
  {
    id: "untouched-lead",
    playbook: "F5",
    title: "Untouched-lead journey",
    when: "Continuous trigger: advised, open, no SLM call or note past the set hours",
    who: "Unit Head",
    available: true,
    notes: [
      "Call me back and send the estimate hand off to the SLM; not now asks whether to check back later.",
      "No reply: one reminder, then a call task for the SLM, then closed as unreachable.",
    ],
    needs: [],
    templates: ["patient_advice_followup", "patient_reminder"],
    build: (i) =>
      spec(
        `Untouched-lead journey (${i.unitLabel})`,
        i,
        { kind: "trigger", trigger: "untouched_lead", segmentBy: "case_mix" },
        [
          msg(
            "open",
            `Hello from ${at(i)}. Your doctor gave you advice at your recent visit. How can we help you with the next step?`,
            "ask",
            {
              template: "patient_advice_followup",
              buttons: [
                ["call", "Call me back"],
                ["estimate", "Send the estimate"],
                ["later", "Not now"],
              ],
            },
          ),
          choice(
            "ask",
            48,
            [
              ["call", "call_slm"],
              ["estimate", "estimate_slm"],
              ["later", "later"],
            ],
            "remind",
          ),
          msg(
            "later",
            "Thank you. Shall we check back with you in a few weeks?",
            "ask_later",
            {
              buttons: [
                ["yes", "Yes, later"],
                ["no", "No, thank you"],
              ],
            },
          ),
          choice(
            "ask_later",
            24,
            [
              ["yes", "check_later"],
              ["no", "declined"],
            ],
            "declined",
          ),
          msg(
            "remind",
            `A reminder from ${at(i)}: we are here to help you plan your next step.`,
            "ask_again",
            {
              template: "patient_reminder",
              buttons: [
                ["call", "Call me back"],
                ["later", "Not now"],
              ],
            },
          ),
          choice(
            "ask_again",
            48,
            [
              ["call", "call_slm"],
              ["later", "later"],
            ],
            "late_slm",
          ),
          handoff("call_slm", "handed_off"),
          handoff("estimate_slm", "handed_off"),
          handoff("late_slm", "unreachable"),
          end("handed_off", "handed_off"),
          end("check_later", "completed"),
          end("declined", "declined"),
          end("unreachable", "unreachable"),
        ],
        { wants_call: "call_slm", cost_question: "estimate_slm" },
      ),
  },
  {
    id: "win-back",
    playbook: "F6",
    title: "Win-back journey",
    when: "Monthly cohort: leads marked lost",
    who: "Unit Head",
    available: true,
    notes: [
      "Treated elsewhere, deceased and do-not-disturb leads stay out through the audience's exclusions (setting journeys.dnd_dispositions).",
      "Lost reasons from SLM notes are not in the audience data yet, so one message goes to the whole cohort.",
    ],
    needs: [],
    templates: ["patient_callback_offer", "patient_final_reminder"],
    build: (i) =>
      spec(
        `Win-back journey (${i.unitLabel})`,
        i,
        { kind: "trigger", trigger: "win_back", segmentBy: "lead_status" },
        [
          msg(
            "open",
            `Hello from ${at(i)}. We would like to help you with your care. Would you like a call from our team?`,
            "ask",
            {
              template: "patient_callback_offer",
              buttons: [
                ["call", "Yes, call me"],
                ["cost", "Ask about cost"],
                ["no", "No, thank you"],
              ],
            },
          ),
          choice(
            "ask",
            72,
            [
              ["call", "call_slm"],
              ["cost", "cost_slm"],
              ["no", "declined"],
            ],
            "final",
          ),
          msg(
            "final",
            `A last message from ${at(i)}: reply or tap below if you would like us to call you.`,
            "ask_final",
            {
              template: "patient_final_reminder",
              buttons: [
                ["call", "Yes, call me"],
                ["no", "No, thank you"],
              ],
            },
          ),
          choice(
            "ask_final",
            48,
            [
              ["call", "call_slm"],
              ["no", "declined"],
            ],
            "unreachable",
          ),
          handoff("call_slm", "handed_off"),
          handoff("cost_slm", "handed_off"),
          end("handed_off", "handed_off"),
          end("declined", "declined"),
          end("unreachable", "unreachable"),
        ],
        { wants_call: "call_slm", cost_question: "cost_slm" },
      ),
  },
  {
    id: "cohort-campaign",
    playbook: "F7",
    title: "Cohort campaign",
    when: "As planned: patients advised in a specialty within a period",
    who: "Unit Head with the clinical lead",
    available: true,
    notes: [
      "A clinical cohort: the specialty's clinical lead reviews the wording once before approval.",
      "Runs with the holdout share from the settings; results compare the two groups.",
    ],
    needs: ["specialties", "date"],
    templates: ["patient_campaign_invitation", "patient_final_reminder"],
    build: (i) =>
      spec(
        `Cohort campaign (${i.unitLabel})`,
        i,
        {
          kind: "cohort",
          specialties: i.specialties?.length ? i.specialties : ["<specialty>"],
          segmentBy: "case_mix",
        },
        [
          msg(
            "open",
            `${at(i)} invites you to meet our team on ${i.date ?? "<date>"}. Would you like to book a consultation?`,
            "ask",
            {
              template: "patient_campaign_invitation",
              buttons: [
                ["book", "Book a visit"],
                ["call", "Call me"],
                ["no", "Not now"],
              ],
            },
          ),
          choice(
            "ask",
            72,
            [
              ["book", "book_slm"],
              ["call", "call_slm"],
              ["no", "declined"],
            ],
            "final",
          ),
          msg(
            "final",
            `A last message from ${at(i)}: tap below if you would like to book a visit.`,
            "ask_final",
            {
              template: "patient_final_reminder",
              buttons: [
                ["book", "Book a visit"],
                ["no", "Not now"],
              ],
            },
          ),
          choice(
            "ask_final",
            48,
            [
              ["book", "book_slm"],
              ["no", "declined"],
            ],
            "unreachable",
          ),
          handoff("book_slm", "booked"),
          handoff("call_slm", "handed_off"),
          end("booked", "booked"),
          end("handed_off", "handed_off"),
          end("declined", "declined"),
          end("unreachable", "unreachable"),
        ],
        { wants_call: "call_slm" },
      ),
  },
  {
    id: "estimate-follow-up",
    playbook: "F8",
    title: "Estimate follow-up",
    when: "Continuous trigger: given an estimate, not booked",
    who: "Unit Head",
    available: true,
    notes: ["Call back and a revised estimate hand off to the SLM."],
    needs: [],
    templates: ["patient_estimate_ready", "patient_reminder"],
    build: (i) =>
      spec(
        `Estimate follow-up (${i.unitLabel})`,
        i,
        {
          kind: "trigger",
          trigger: "estimate_follow_up",
          segmentBy: "payor_group",
        },
        [
          msg(
            "open",
            `Hello from ${at(i)}. Your estimate is ready. Would you like to talk it through with us?`,
            "ask",
            {
              template: "patient_estimate_ready",
              buttons: [
                ["call", "Call me back"],
                ["revise", "Revised estimate"],
                ["later", "Not now"],
              ],
            },
          ),
          choice(
            "ask",
            48,
            [
              ["call", "call_slm"],
              ["revise", "revise_slm"],
              ["later", "declined"],
            ],
            "remind",
          ),
          msg(
            "remind",
            `A reminder from ${at(i)}: we are here to help with your estimate.`,
            "ask_again",
            {
              template: "patient_reminder",
              buttons: [
                ["call", "Call me back"],
                ["later", "Not now"],
              ],
            },
          ),
          choice(
            "ask_again",
            48,
            [
              ["call", "call_slm"],
              ["later", "declined"],
            ],
            "late_slm",
          ),
          handoff("call_slm", "handed_off"),
          handoff("revise_slm", "handed_off"),
          handoff("late_slm", "unreachable"),
          end("handed_off", "handed_off"),
          end("declined", "declined"),
          end("unreachable", "unreachable"),
        ],
        { wants_call: "call_slm", cost_question: "revise_slm" },
      ),
  },
  {
    id: "appointment-reminder",
    playbook: "F9",
    title: "Appointment reminder",
    when: "Continuous trigger: a booked admission or procedure date",
    who: "Unit Head",
    available: false,
    missing:
      "A booked admission or procedure date per patient. The audience reads advised leads from cc_ai (lead_followup, advice); admissions there are past HIS admissions, and no future booking date (OCTA's planned admission or the HIS pre-admission booking) is loaded. The trigger can be added once that date is in cc_ai; the template would also need a date per patient, which the engine does not fill yet.",
    notes: ["Reschedule and cancel would hand off to the SLM the same day."],
    needs: ["date"],
    templates: ["patient_appointment_reminder"],
    build: (i) =>
      spec(
        `Appointment reminder (${i.unitLabel})`,
        i,
        { kind: "cohort", segmentBy: "case_mix" },
        [
          msg(
            "open",
            `A reminder from ${at(i)}: your visit is on ${i.date ?? "<date>"}.`,
            "ask",
            {
              template: "patient_appointment_reminder",
              buttons: [
                ["confirm", "Confirm"],
                ["move", "Reschedule"],
                ["cancel", "Cancel"],
              ],
            },
          ),
          choice(
            "ask",
            24,
            [
              ["confirm", "confirmed"],
              ["move", "move_slm"],
              ["cancel", "cancel_slm"],
            ],
            "unconfirmed",
          ),
          handoff("move_slm", "handed_off"),
          handoff("cancel_slm", "handed_off"),
          end("confirmed", "booked"),
          end("handed_off", "handed_off"),
          end("unconfirmed", "unreachable"),
        ],
      ),
  },
  {
    id: "callback-offer",
    playbook: "F10",
    title: "Callback offer",
    when: "When SLMs cannot reach patients",
    who: "Unit Head",
    available: true,
    notes: [
      "The patient picks morning, afternoon or evening; the hand-off carries the choice to the SLM's call task.",
      "The audience reads only each lead's last call disposition, not a count of not-reachable calls: narrow the cohort by date until a repeated not-reachable filter exists.",
    ],
    needs: [],
    templates: ["patient_callback_offer", "patient_reminder"],
    build: (i) =>
      spec(
        `Callback offer (${i.unitLabel})`,
        i,
        { kind: "cohort", leadStatus: ["open"], segmentBy: "case_mix" },
        [
          msg(
            "open",
            `Hello from ${at(i)}. We tried to reach you. When is a good time for our team to call you?`,
            "ask",
            {
              template: "patient_callback_offer",
              buttons: [
                ["morning", "Morning"],
                ["afternoon", "Afternoon"],
                ["evening", "Evening"],
              ],
            },
          ),
          choice(
            "ask",
            48,
            [
              ["morning", "call_slm"],
              ["afternoon", "call_slm"],
              ["evening", "call_slm"],
            ],
            "remind",
          ),
          msg(
            "remind",
            `A reminder from ${at(i)}: tap a time and our team will call you.`,
            "ask_again",
            {
              template: "patient_reminder",
              buttons: [
                ["morning", "Morning"],
                ["afternoon", "Afternoon"],
                ["evening", "Evening"],
              ],
            },
          ),
          choice(
            "ask_again",
            48,
            [
              ["morning", "call_slm"],
              ["afternoon", "call_slm"],
              ["evening", "call_slm"],
            ],
            "unreachable",
          ),
          handoff("call_slm", "handed_off"),
          end("handed_off", "handed_off"),
          end("unreachable", "unreachable"),
        ],
        { wants_call: "call_slm" },
      ),
  },
  {
    id: "feedback-request",
    playbook: "F11",
    title: "Feedback request",
    when: "After a declined advice",
    who: "Marketing or Unit Head",
    available: true,
    notes: [
      "A poor rating hands off for a call (the playbook's G10 sends it to the Unit Head; journeys hand off to the lead's SLM today).",
      "Recently discharged patients are not in the audience data (it reads advised leads), so this runs on declined (lost) leads.",
    ],
    needs: [],
    templates: ["patient_feedback_request"],
    build: (i) =>
      spec(
        `Feedback request (${i.unitLabel})`,
        i,
        { kind: "cohort", leadStatus: ["lost"], segmentBy: "case_mix" },
        [
          msg("open", `How was your experience with ${at(i)}?`, "ask", {
            template: "patient_feedback_request",
            buttons: [
              ["good", "Good"],
              ["okay", "Okay"],
              ["poor", "Poor"],
            ],
          }),
          choice(
            "ask",
            72,
            [
              ["good", "thanks"],
              ["okay", "thanks"],
              ["poor", "poor_call"],
            ],
            "no_answer",
          ),
          msg("thanks", "Thank you for telling us.", "done"),
          msg(
            "poor_call",
            "We are sorry to hear that. A member of our team will call you.",
            "poor_slm",
          ),
          handoff("poor_slm", "handed_off"),
          end("done", "completed"),
          end("handed_off", "handed_off"),
          end("no_answer", "unreachable"),
        ],
      ),
  },
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

export type LibraryDraft =
  | { ok: true; spec: JourneySpec; notes: string[] }
  | { ok: false; code: string; message: string };

/**
 * A ready-made journey as a spec for one unit, with template params and button labels from the templates
 * store when it answers (`templates`), else from the fields declared here.
 */
export function specFromLibrary(
  id: string,
  i: LibraryInput,
  templates: readonly JourneyTemplate[] | null,
): LibraryDraft {
  const item = LIBRARY.find((x) => x.id === id);
  if (!item)
    return {
      ok: false,
      code: "not_found",
      message: "No ready-made journey has that id.",
    };
  if (!item.available)
    return {
      ok: false,
      code: "not_available",
      message: `${item.title} is not available: ${item.missing}`,
    };
  if (i.date !== undefined && !DATE.test(i.date))
    return {
      ok: false,
      code: "invalid_date",
      message: "The date is YYYY-MM-DD.",
    };
  if (item.needs.includes("specialties") && !i.specialties?.length)
    return {
      ok: false,
      code: "specialties_required",
      message: `${item.title} needs the cohort's specialties.`,
    };
  const date = i.date ? dayLabel(i.date) : undefined;
  const s = item.build({ ...i, ...(date ? { date } : {}) });
  const notes = [...item.notes];
  const byName = new Map((templates ?? []).map((t) => [t.metaName, t]));
  for (const step of s.steps) {
    if (step.kind !== "message" || !step.template) continue;
    const t = byName.get(step.template.name);
    const fields = t?.fields ?? DECLARED_FIELDS[step.template.name] ?? [];
    const params: string[] = [];
    for (const f of fields) {
      if (f === "unit") params.push(i.unitLabel);
      else if (f === "date") {
        if (!date)
          return {
            ok: false,
            code: "date_required",
            message: `${item.title} uses ${step.template.name}, which takes a date: give the date (YYYY-MM-DD).`,
          };
        params.push(date);
      } else
        return {
          ok: false,
          code: "field_not_supported",
          message: `${step.template.name} takes {{${f}}}, which a ready-made journey does not fill. Start from the spec in Claude instead.`,
        };
    }
    step.template.params = params;
    const quick = (t?.buttons ?? []).filter((b) => b.type === "quick_reply");
    if (quick.length && step.buttons?.length === quick.length)
      step.buttons.forEach((b, k) => (b.label = { en: quick[k]!.text }));
    else if (t && step.buttons?.length && quick.length !== step.buttons.length)
      notes.push(
        `${step.template.name} has ${quick.length} quick replies in the templates store; the step offers ${step.buttons.length}. Check the buttons before testing.`,
      );
  }
  if (!templates)
    notes.push(
      "The templates store did not answer, so params follow the fields declared in the library.",
    );
  return { ok: true, spec: s, notes };
}

/** The library as the tool and the pages list it: what each is, whether it can be drafted and its spec. */
export function libraryList(
  unitKey: string | null,
  templates: readonly JourneyTemplate[] | null,
) {
  const byName = new Map((templates ?? []).map((t) => [t.metaName, t]));
  return LIBRARY.map((x) => ({
    id: x.id,
    playbook: x.playbook,
    title: x.title,
    when: x.when,
    who: x.who,
    available: x.available,
    ...(x.missing ? { missing: x.missing } : {}),
    needs: x.needs,
    notes: x.notes,
    templates: x.templates.map((name) => ({
      name,
      status: templates ? (byName.get(name)?.status ?? "not_in_store") : null,
      sendable: templates ? (byName.get(name)?.sendable ?? false) : null,
    })),
    spec: withPlaceholders(
      x.build({ unitKey: unitKey ?? "<unit>", unitLabel: "<unit name>" }),
    ),
  }));
}

/** A listed spec's template params as placeholders for Claude to fill: <unit name>, <date>. */
function withPlaceholders(s: JourneySpec): JourneySpec {
  for (const step of s.steps)
    if (step.kind === "message" && step.template)
      step.template.params = (DECLARED_FIELDS[step.template.name] ?? []).map(
        (f) => `<${f === "unit" ? "unit name" : f}>`,
      );
  return s;
}
