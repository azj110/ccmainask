import { z } from "zod";
import type { OctaProfile } from "../platform-routes.js";
import { UNIT_BY_KEY } from "../units.js";
import {
  authorizeSelection,
  newActionCache,
  selectionFiltersSchema,
  selectionMeta,
  selectionTable,
} from "./actions.js";
import { DATASET_KEYS, DATASETS } from "./datasets.js";
import type { Report } from "./scheduler.js";
import { deps, escapeHtml, istDate } from "./store.js";
import { userUnits, type OctaUser } from "./users.js";
import { buildXlsx, XLSX_CONTENT_TYPE } from "./xlsx.js";

/**
 * A saved report's scope. Row-level narrowing is not part of it. Without saved dates a
 * run uses month to date, the same default the dashboard applies on screen.
 */
export const ReportDefinitionSchema = z
  .object({
    dataset: z.enum(DATASET_KEYS),
    filters: selectionFiltersSchema
      .omit({ ownItems: true, uhids: true, exceptUhids: true, columns: true })
      .strict()
      .default({ payor: "All", casemix: "All", base: "op" }),
    columns: z.array(z.string().min(1).max(100)).min(1).max(64).optional(),
  })
  .strict();

const profileOf = async (owner: OctaUser): Promise<OctaProfile> => ({
  role: owner.role,
  unitKeys: await userUnits(owner),
  patientDetail: true,
  exportAndEmail: owner.role !== "doctor",
  admin: owner.role === "admin",
  ...(owner.pages ? { pages: owner.pages } : {}),
});

/** Re-queries current data under the owner's and each recipient's present scope. */
export async function renderReport(
  report: Report,
  context?: { owner: OctaUser },
) {
  const definition = ReportDefinitionSchema.safeParse(report.definition);
  if (!definition.success || !context || !report.schedule)
    throw new Error("report definition unavailable");
  const profile = await profileOf(context.owner);
  const cache = newActionCache();
  const selection = await authorizeSelection({
    profile,
    unitKey: report.unitKey,
    recipients: report.schedule.recipients,
    selection: {
      kind: definition.data.dataset,
      filters: {
        ...definition.data.filters,
        ...(definition.data.columns
          ? { columns: definition.data.columns }
          : {}),
      },
    },
    cache,
  });
  const { table } = await selectionTable(
    report.unitKey,
    selection,
    profile,
    cache,
  );
  const unit = UNIT_BY_KEY.get(report.unitKey)!.label;
  const count = table.rows.length;
  return {
    html:
      `<p><b>${escapeHtml(report.name)}</b></p>` +
      `<p>${escapeHtml(DATASETS[selection.kind].label)}, ${escapeHtml(unit)}: ` +
      `${count} ${count === 1 ? "record" : "records"}. Full list attached as Excel.</p>` +
      (table.status === "partial"
        ? `<p>Partial data. ${escapeHtml(table.reason ?? "")}</p>`
        : ""),
    attachments: [
      {
        filename: `octa-${report.id}-${istDate(deps.now())}.xlsx`,
        contentType: XLSX_CONTENT_TYPE,
        content: buildXlsx({
          sheetName: report.name,
          meta: selectionMeta(report.unitKey, selection, table),
          columns: table.columns,
          rows: table.rows,
        }),
      },
    ],
  };
}
