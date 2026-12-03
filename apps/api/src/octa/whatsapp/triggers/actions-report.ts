import type { DatasetKey } from "../../platform/datasets.js";
import type { Report } from "../../platform/scheduler.js";
import type { MailAttachment } from "../../platform/smtp.js";
import { deps, istDate } from "../../platform/store.js";
import { userUnits, type OctaUser } from "../../platform/users.js";
import { UNIT_BY_KEY } from "../../units.js";

/**
 * Report attachments for a fired scope (PRD T5.3), run under the recipient's own access: the
 * recipient is the report's owner and its only recipient, so authorizeSelection refuses anyone
 * who could not open that dataset for that unit on screen.
 *
 * Rule F: a WhatsApp PDF only for datasets with no patient (or doctor) rows. This is an explicit
 * allow-list, not "shape !== patient", so a new dataset is email-only until someone adds it here.
 * The platform renderers load lazily (as scheduler.ts does): they reach platform-routes, which
 * mounts this module.
 */
const REPORTS_PK = "OCTA#REPORTS";
export const WHATSAPP_PDF_DATASETS: readonly DatasetKey[] = Object.freeze([
  "flash",
  "mom",
  "opportunity",
]);

export type ReportRefusal =
  | "report_not_found"
  | "report_unit_unknown"
  | "report_scope_denied"
  | "report_has_patient_rows"
  | "report_failed";

export async function loadReport(reportId: string): Promise<Report | null> {
  const item = await deps.db.get(
    deps.tables.config,
    REPORTS_PK,
    `REPORT#${reportId}`,
  );
  if (!item || item.deletedAt) return null;
  return (item.report as Report | undefined) ?? null;
}

/** The report's dataset key, or null when its definition is invalid. */
export async function reportDataset(
  report: Report,
): Promise<DatasetKey | null> {
  const { ReportDefinitionSchema } = await import(
    "../../platform/report-render.js"
  );
  const parsed = ReportDefinitionSchema.safeParse(report.definition);
  return parsed.success ? parsed.data.dataset : null;
}

/** Swappable for tests: the real renderers read Redshift. */
export const reportDeps = {
  /** Excel by email, as the scheduled report does. */
  email: async (
    report: Report,
    unitKey: string,
    user: OctaUser & { email: string },
  ): Promise<{ html: string; attachments: MailAttachment[] }> => {
    const { renderReport } = await import("../../platform/report-render.js");
    const out = await renderReport(
      {
        ...report,
        unitKey,
        schedule: { cadence: "daily", hour: 8, recipients: [user.email] },
      },
      { owner: user },
    );
    return { html: out.html, attachments: out.attachments ?? [] };
  },
  /** A PDF of the table, for a WhatsApp document header. */
  pdf: async (
    report: Report,
    unitKey: string,
    user: OctaUser & { email: string },
  ): Promise<{ filename: string; bytes: Uint8Array }> => {
    const { ReportDefinitionSchema } = await import(
      "../../platform/report-render.js"
    );
    const {
      authorizeSelection,
      newActionCache,
      selectionMeta,
      selectionTable,
    } = await import("../../platform/actions.js");
    const { buildPdf } = await import("../../platform/pdf.js");
    const definition = ReportDefinitionSchema.parse(report.definition);
    const profile = {
      role: user.role,
      unitKeys: await userUnits(user),
      patientDetail: false,
      exportAndEmail: user.role !== "doctor",
      admin: user.role === "admin",
      ...(user.pages ? { pages: user.pages } : {}),
    };
    const cache = newActionCache();
    const selection = await authorizeSelection({
      profile,
      unitKey,
      recipients: [user.email],
      selection: {
        kind: definition.dataset,
        filters: {
          ...definition.filters,
          ...(definition.columns ? { columns: definition.columns } : {}),
        },
      },
      cache,
    });
    const { table } = await selectionTable(unitKey, selection, profile, cache);
    const bytes = buildPdf({
      title: report.name,
      meta: selectionMeta(unitKey, selection, table),
      columns: table.columns,
      rows: table.rows,
    });
    return {
      filename: `octa-${report.id}-${istDate(deps.now())}.pdf`,
      bytes: new Uint8Array(bytes),
    };
  },
};

type Target = { report: Report; unitKey: string };

/** Which unit the report runs for, and whether this user may have it by this channel. */
export async function reportTarget(
  reportId: string,
  scopeUnitKey: string | undefined,
  user: OctaUser & { userId: string },
  via: "email" | "whatsapp_pdf",
): Promise<
  { ok: true; target: Target } | { ok: false; reason: ReportRefusal }
> {
  const report = await loadReport(reportId);
  if (!report) return { ok: false, reason: "report_not_found" };
  const dataset = await reportDataset(report);
  if (!dataset) return { ok: false, reason: "report_failed" };
  if (via === "whatsapp_pdf" && !WHATSAPP_PDF_DATASETS.includes(dataset))
    return { ok: false, reason: "report_has_patient_rows" };
  const unitKey = scopeUnitKey ?? report.unitKey;
  if (!UNIT_BY_KEY.has(unitKey))
    return { ok: false, reason: "report_unit_unknown" };
  if (
    !user.email ||
    user.disabled ||
    user.role === "doctor" ||
    !(await userUnits(user)).includes(unitKey)
  )
    return { ok: false, reason: "report_scope_denied" };
  return { ok: true, target: { report, unitKey } };
}
