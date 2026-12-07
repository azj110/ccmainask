/**
 * Production wiring for the CRM adapter (lane am-crm-adapter). Loaded only when a CRM tool or route is first
 * used. Until OCTA's API details arrive the API is the not-configured client and there is no robot (am-rpa), so
 * with the default `manual` routes every change becomes a ticket for Prodigy CRM support and nothing reaches
 * OCTA. Tickets are emailed with the ledger's send-once mail path, which obeys `notify.email_enabled`; the
 * requester is told through productionNotify(). Tests never load this file.
 *
 * The locked record is am-audit-rules' (built in parallel): until the integrator passes it in, a stand-in keeps
 * each entry once (ifNew) in the config table.
 */
import { randomUUID } from "node:crypto";
import type { LockedRecord } from "../contracts.js";
import type { ToolsDeps } from "../tools/deps.js";
import { FOOTER, MAIL_FROM_NAME, sendOnce } from "../notify/email.js";
import { istDay } from "../settings/calendar.js";
import { productionNotify } from "../wiring.js";
import { loadSlms } from "../worklist/run.js";
import { sqlLeadSource, type LeadSource } from "../worklist/source.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import { deps as platform } from "../../octa/platform/store.js";
import { checkScope } from "../scope.js";
import { notConfiguredOcta } from "./octa-api.js";
import { CrmStore } from "./store.js";
import { crmOf, type Crm } from "./tools.js";

/** Stand-in for am-audit-rules' locked record: append-only (ifNew) in the config table. */
export const configTableLocked =
  (d: Pick<ToolsDeps, "db" | "table">): LockedRecord =>
  async (e) => {
    await d.db.transact([
      {
        table: d.table,
        item: {
          pk: `CRM#LOCKED#${istDay(new Date(e.at))}`,
          sk: `${e.at}#${randomUUID()}`,
          entity: "crm_locked_standin",
          ...JSON.parse(JSON.stringify(e)),
        },
        ifNew: true,
      },
    ]);
  };

function leadSource(): LeadSource {
  const c = ccAiConfig(process.env);
  if (!c) return { leads: async () => [] };
  return sqlLeadSource(redshiftData(c, undefined, 120_000).run);
}

export async function productionCrm(
  d: ToolsDeps,
  // Integrator: the Object Lock record when the stack has one, else the config-table stand-in.
  locked: LockedRecord = d.lockedRecord ?? configTableLocked(d),
): Promise<Crm> {
  return crmOf({
    tools: d,
    store: new CrmStore(d.db, d.table),
    octa: notConfiguredOcta("api"),
    robot: null,
    leads: leadSource(),
    slms: loadSlms,
    locked,
    scopeCheck: checkScope,
    notify: await productionNotify(),
    supportMail: async (m) =>
      sendOnce(
        {
          db: d.db,
          table: d.table,
          sendMail: platform.sendMail,
          now: d.now,
          settings: d.settings,
        },
        { pk: `CRM#TICKETMAIL#${m.ticketId}`, sk: "MAIL" },
        {
          to: m.to,
          subject: m.subject,
          html: m.html + FOOTER,
          fromName: MAIL_FROM_NAME,
        },
        {
          actor: "system:crm",
          action: "crm_ticket_mail",
          detail: { kind: "crm_ticket" },
        },
      ),
  });
}
