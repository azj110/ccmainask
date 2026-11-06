import { z } from "zod";
import { UNIT_BY_KEY } from "../units.js";
import { deps } from "./store.js";

/**
 * Settings key slmRouting: {unitKey: {department: SLM email}}, supplied by Purnika.
 * Department keys match the raw captured value exactly. This is the only route from a
 * patient's department to an SLM: display names are never used, because a wrong match
 * would send patient data to the wrong person.
 */
export const slmRoutingSchema = z.record(
  z.string().refine((unit) => UNIT_BY_KEY.has(unit)),
  z.record(
    z.string().max(200),
    z.string().trim().toLowerCase().email().max(254),
  ),
);

export type MissingRecipient = { name: string; reason: string };
export const slmLabel = (department: unknown) =>
  `SLM for ${typeof department === "string" && department.trim() ? department : "Unspecified"}`;

/** Unmapped departments block the whole send and are named to the user. */
export class SlmUnmapped extends Error {
  constructor(readonly missing: MissingRecipient[]) {
    super("slm_not_mapped");
  }
}

/** A corrupt stored mapping throws; an absent one is empty, so everything is unmapped. */
export async function loadSlmRouting(
  unitKey: string,
): Promise<Map<string, string>> {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#slmRouting",
    "CURRENT",
  );
  if (!item) return new Map();
  const parsed = slmRoutingSchema.safeParse(item.value);
  if (!parsed.success) throw new Error("invalid SLM routing configuration");
  return new Map(Object.entries(parsed.data[unitKey] ?? {}));
}

/** Throws SlmUnmapped naming every department without an SLM. */
export async function assertDepartmentsMapped(
  unitKey: string,
  departments: string[],
) {
  const routing = await loadSlmRouting(unitKey);
  const missing = departments
    .filter((department) => !routing.has(department))
    .map((department) => ({
      name: slmLabel(department),
      reason: "slm_not_mapped",
    }));
  if (missing.length) throw new SlmUnmapped(missing);
}

export type MailTemplate = { subject: string; body: string };
/**
 * DRAFT wording pending owner review, editable in Settings through emailTemplates. The
 * tokens hold no patient identifier, so a template cannot put one in a subject line.
 */
export const DRAFT_TEMPLATES = {
  followup: {
    subject: "Follow-up requested: {unit} {department}",
    body: "{sender} has asked you to follow up on {count} leads in {unit} {department}. Please review them in the Command Center: {link}",
  },
  nudge: {
    subject:
      "Reminder ({days} days): follow-up pending for {unit} {department}",
    body: "A follow-up requested on {date} by {sender} is still open for {count} leads. Please review them in the Command Center: {link}",
  },
} as const;

/** The administered template when valid, otherwise the caller's default (PRD). */
export async function configuredTemplate(
  key: string,
): Promise<MailTemplate | undefined> {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#emailTemplates",
    "CURRENT",
  );
  const value = (
    item?.value as
      | Record<string, { subject?: unknown; body?: unknown }>
      | undefined
  )?.[key];
  return typeof value?.subject === "string" && typeof value.body === "string"
    ? { subject: value.subject, body: value.body }
    : undefined;
}

export const fillTemplate = (text: string, tokens: Record<string, string>) =>
  text
    .replace(/\{(\w+)\}/g, (whole, name: string) => tokens[name] ?? whole)
    .replace(/ {2,}/g, " ")
    .trim();
