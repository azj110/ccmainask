/**
 * The worklist's part of the Unit Head's 9:00 digest (US-2.19, Flow 2.5): yesterday's completion by SLM and
 * the leads untouched for 48 hours (US-2.11), with the SLM's name. Read from the same config table as the
 * digest, so review/digest.ts calls it in its `am-worklist` block with no new wiring. Aggregates, CRM lead ids
 * and staff names only.
 */
import type { ActionRole } from "../contracts.js";
import type { Db } from "../../octa/platform/store.js";
import { addDays } from "../settings/calendar.js";
import { escapeHtml } from "../../octa/platform/store.js";
import { WorklistStore } from "./store.js";
import type { SilentFlag } from "./store.js"; // am-worklist-ui

export interface SlmCompletion {
  unitKey: string;
  slmName: string;
  day: string;
  listed: number;
  replied: number;
  verified: number;
  carried: boolean;
}

export interface UntouchedLead {
  unitKey: string;
  crmLeadId: string;
  department: string;
  slmName: string;
  firstListedOn: string;
  hours: number;
}

export interface WorklistDigestSection {
  completion: SlmCompletion[];
  untouched: UntouchedLead[];
  /** am-worklist-ui (Flow 2.1): SLMs flagged today for not opening or answering their last lists. */
  silent?: SilentFlag[];
}

/** Roles whose digest carries the worklist section (PRD: the Unit Head digest). */
export const WORKLIST_DIGEST_ROLES: readonly ActionRole[] = ["unit-head"];

export async function worklistDigestSection(
  deps: { db: Db; table: string },
  person: { role: ActionRole; unitKeys: readonly string[] },
  day: string,
): Promise<WorklistDigestSection | null> {
  if (!WORKLIST_DIGEST_ROLES.includes(person.role)) return null;
  const store = new WorklistStore(deps.db, deps.table);
  const yesterday = addDays(day, -1);
  const completion: SlmCompletion[] = [];
  const untouched: UntouchedLead[] = [];
  const silent: SilentFlag[] = []; // am-worklist-ui
  for (const unitKey of person.unitKeys) {
    silent.push(...(await store.silentFlags(unitKey, day))); // am-worklist-ui
    for (const s of await store.summaries(unitKey, yesterday)) {
      const items = (await store.items(s.slmId, yesterday)).filter(
        (r) => r.item.unitKey === unitKey,
      );
      completion.push({
        unitKey,
        slmName: s.slmName,
        day: yesterday,
        listed: items.length,
        replied: items.filter((r) => r.item.code !== undefined).length,
        verified: items.filter((r) => r.item.status === "verified").length,
        carried: s.carried,
      });
    }
    for (const e of await store.escalations(unitKey))
      if (!e.resolvedOn && e.escalatedOn <= day)
        untouched.push({
          unitKey,
          crmLeadId: e.crmLeadId,
          department: e.department,
          slmName: e.slmName,
          firstListedOn: e.firstListedOn,
          hours: e.hours,
        });
  }
  if (!completion.length && !untouched.length && !silent.length) return null;
  completion.sort(
    (a, b) =>
      a.unitKey.localeCompare(b.unitKey) || a.slmName.localeCompare(b.slmName),
  );
  untouched.sort(
    (a, b) =>
      a.firstListedOn.localeCompare(b.firstListedOn) ||
      a.crmLeadId.localeCompare(b.crmLeadId),
  );
  return { completion, untouched, ...(silent.length ? { silent } : {}) };
}

/** The section as digest HTML. Pure; `unitLabel` from the digest. */
export function worklistDigestHtml(
  s: WorklistDigestSection,
  unitLabel: (unitKey: string) => string,
): string {
  const done = s.completion.length
    ? `<h3>Worklists yesterday (${s.completion.length})</h3><ul>${s.completion
        .map(
          (c) =>
            `<li>${escapeHtml(c.slmName)}, ${escapeHtml(unitLabel(c.unitKey))}: ${c.replied} of ${c.listed} answered, ${c.verified} verified in the CRM${c.carried ? " (list carried over: data not complete)" : ""}.</li>`,
        )
        .join("")}</ul>`
    : "";
  const left = s.untouched.length
    ? `<h3>Leads still untouched, escalated to you (${s.untouched.length})</h3><ul>${s.untouched
        .map(
          (u) =>
            `<li>CRM ${escapeHtml(u.crmLeadId)}, ${escapeHtml(u.department)}, ${escapeHtml(unitLabel(u.unitKey))}: on ${escapeHtml(u.slmName)}'s list since ${escapeHtml(u.firstListedOn)}, no call or note in the CRM after ${u.hours} hours.</li>`,
        )
        .join("")}</ul>`
    : "";
  // --- am-worklist-ui ---
  const quiet = s.silent?.length
    ? `<h3>SLMs not opening their worklist (${s.silent.length})</h3><ul>${s.silent
        .map(
          (f) =>
            `<li>${escapeHtml(f.slmName)}, ${escapeHtml(unitLabel(f.unitKey))}: no opening and no reply on the lists of ${f.listDays.map(escapeHtml).join(" and ")}.</li>`,
        )
        .join("")}</ul>`
    : "";
  // --- end am-worklist-ui ---
  return done + left + quiet;
}
