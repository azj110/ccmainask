import {
  withRequestWork,
  requestWork,
  RequestDeadlineError,
} from "@aster/runtime";
import express from "express";
import { z } from "zod";
import {
  exportWork,
  invocationDeadline,
  type OctaContext,
} from "../context.js";
import { audit, octaProfile } from "../platform-routes.js";
import { payloadPages } from "../data/projection.js";
import { loadExport, EXPORT_MAX_ROWS as MAX_ROWS } from "../data/drill.js";
import { ageSubsetSchema, departmentSchema } from "../data/drill-filter.js";
import { UNIT_BY_KEY } from "../units.js";
import {
  CUSTOM_REPORT,
  CUSTOM_SOURCES,
  DATASET_KEYS,
  DATASETS,
  DatasetFailure,
  exportMeta,
  loadDatasetTable,
  type DatasetKey,
} from "./datasets.js";
import { buildPdf, PDF_CONTENT_TYPE } from "./pdf.js";
import { buildXlsx, XLSX_CONTENT_TYPE } from "./xlsx.js";

const date = z.iso.date();
const inputSchema = z
  .object({
    format: z.enum(["csv", "xlsx", "pdf"]),
    kind: z.enum([...DATASET_KEYS, "custom"]),
    unitKey: z.string().min(1).max(64).optional(),
    /** Multi-unit scope (cluster/group views). xlsx/pdf only; each must be authorized. */
    unitKeys: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    from: date,
    to: date,
    payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
    casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
    base: z.enum(["op", "advised"]).default("op"),
    doctor: z.string().trim().min(1).max(200).optional(),
    ageSubset: ageSubsetSchema.optional(),
    department: departmentSchema.optional(),
    /** csv keeps its masked default. xlsx/pdf default to unmasked rows for the role (owner decision). */
    patientDetail: z.boolean().optional(),
    /** Custom report only: grid to read and the named columns to keep. */
    customSource: z.enum(CUSTOM_SOURCES).optional(),
    columns: z.array(z.string().min(1).max(100)).min(1).max(64).optional(),
  })
  .strict();
const CSV_KINDS: readonly string[] = ["pipeline", "olderOpen", "lost"];
const AGE_SUBSET_KINDS: readonly string[] = ["pipeline"];
const DEPARTMENT_KINDS: readonly string[] = ["pipeline", "olderOpen", "lost"];
const columns = [
  "date",
  "unit",
  "department",
  "doctor",
  "slm",
  "casemix",
  "name",
  "uhid",
  "reason",
  "bucket",
];
// Buffered Lambda proxy response: leave envelope/header headroom below 6 MB.
// CSV is UTF-8 text in the bridge; JSON escaping can exceed base64 expansion.
const MAX_BYTES = 4_000_000;
const MAX_ENCODED_BYTES = 5_500_000;
// REST runtime Lambda is 15s; reserve 5s for its surrounding bridge/runtime.
const TIMEOUT_MS = 10000;
class ExportFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(code);
  }
}
const cell = (value: unknown) => {
  const s = value == null ? "" : String(value);
  // Include control/whitespace-prefixed formulas and spreadsheet tab/CR triggers.
  // eslint-disable-next-line no-control-regex -- intentional C0 formula-prefix defense
  return `"${(/^[\s\x00-\x1f]*[=+@-]|^[\t\r\n]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
};

/** One bounded source read, never DOM rows. XLSX and PDF writers are native, no dependency.
 * ponytail: source-view snapshot coverage is unverified; verify dependencies and
 * isolation before claiming snapshot consistency or source/feed completeness.
 */
export function mountOctaExport(app: express.Express, ctx: OctaContext): void {
  app.post(
    "/api/octa/actions/export",
    express.json({ limit: "16kb" }),
    ctx.guarded(async (req, res) => {
      res.set("Cache-Control", "private, no-store");
      const expiresAt = Math.min(
        Date.now() + TIMEOUT_MS,
        invocationDeadline.getStore() ?? Infinity,
        requestWork.getStore()?.deadline ?? Infinity,
      );
      const controller = new AbortController();
      let rejectDeadline!: (error: ExportFailure) => void;
      const stop = (code: string, status: number) => {
        controller.abort(); // pg teardown starts synchronously, before the HTTP timeout settles.
        rejectDeadline(new ExportFailure(code, status));
      };
      const deadline = new Promise<never>((_, reject) => {
        rejectDeadline = reject;
      });
      const timer = setTimeout(
        () => stop("export_timeout", 504),
        Math.max(0, expiresAt - Date.now()),
      );
      const disconnected = () => stop("export_cancelled", 499);
      res.once("close", disconnected);
      void deadline.catch(() => undefined);
      const check = () => {
        if (Date.now() >= expiresAt) {
          controller.abort();
          throw new ExportFailure("export_timeout", 504);
        }
        if (res.destroyed) {
          controller.abort();
          throw new ExportFailure("export_cancelled", 499);
        }
      };
      // Bound every storage wait and propagate the same deadline to source cleanup.
      const bounded = async <T>(work: () => Promise<T>): Promise<T> => {
        check();
        const result = await Promise.race([
          exportWork.run(
            { deadline: expiresAt, signal: controller.signal },
            () => withRequestWork(expiresAt, work, controller.signal),
          ),
          deadline,
        ]);
        check();
        return result;
      };
      let actor: string | undefined;
      let detail: Record<string, unknown> = {};
      try {
        const session = await bounded(() => ctx.session(req, res));
        if (!session) return;
        actor = session.principal.userId;
        const deny = async (reason: string) => {
          await bounded(() =>
            audit({
              actor: actor!,
              action: "octa.export.denied",
              detail: { reason },
            }),
          );
          res.status(403).json({ error: reason });
        };
        if (!ctx.protectedMutation(req)) return await deny("csrf_denied");
        const parsed = inputSchema.safeParse(req.body);
        if (!parsed.success)
          return void res.status(400).json({ error: "invalid_request" });
        const q = parsed.data;
        if (q.ageSubset !== undefined && !AGE_SUBSET_KINDS.includes(q.kind))
          return void res.status(400).json({ error: "invalid_age_subset" });
        const units = q.unitKeys ?? (q.unitKey ? [q.unitKey] : []);
        if (
          units.length === 0 ||
          (q.unitKey !== undefined && q.unitKeys !== undefined) ||
          new Set(units).size !== units.length ||
          (q.format === "csv" &&
            (!CSV_KINDS.includes(q.kind) || q.unitKeys !== undefined)) ||
          // Spec section H offers PDF on the custom report only.
          (q.format === "pdf" && q.kind !== "custom") ||
          (q.department !== undefined &&
            (units.length !== 1 || !DEPARTMENT_KINDS.includes(q.kind))) ||
          (q.kind !== "custom" &&
            (q.customSource !== undefined || q.columns !== undefined))
        )
          return void res.status(400).json({ error: "invalid_request" });
        const patientDetail = q.patientDetail ?? q.format !== "csv";
        if (
          q.from > q.to ||
          Date.parse(q.to) - Date.parse(q.from) > 366 * 86400000
        )
          return void res.status(400).json({ error: "invalid_date_range" });
        const dataset: DatasetKey =
          q.kind === "custom" ? (q.customSource ?? "mom") : q.kind;
        const definition =
          q.kind === "custom" ? CUSTOM_REPORT : DATASETS[dataset];
        const page = definition.page;
        const authorize = async () => {
          const current = await bounded(() => ctx.session(req, res));
          if (!current) return false;
          const profile = await bounded(() => octaProfile(current.principal));
          const reason =
            current.principal.userId !== actor ||
            !current.principal.permissions.includes("dashboard.read") ||
            !profile.exportAndEmail ||
            profile.role === "doctor"
              ? "export_scope_denied"
              : units.some(
                    (key) =>
                      !UNIT_BY_KEY.has(key) || !profile.unitKeys.includes(key),
                  )
                ? "unit_scope_denied"
                : !payloadPages(profile).includes(page)
                  ? "page_scope_denied"
                  : patientDetail &&
                      !(
                        profile.patientDetail &&
                        // Runtime scope is hard false for OCTA logins. Native
                        // exports follow the owner role decision, with audit.
                        (q.format !== "csv" ||
                          (current.principal.scope.patientDetail &&
                            current.principal.scope.phiExport))
                      )
                    ? "phi_scope_denied"
                    : null;
          if (reason) {
            await deny(reason);
            return false;
          }
          return true;
        };
        if (!(await authorize())) return;
        detail = {
          ...(q.unitKeys ? { unitKeys: units } : { unitKey: q.unitKey }),
          kind: q.kind,
          page,
          from: q.from,
          to: q.to,
          patientDetail,
          doctorScoped: !!q.doctor,
          departmentScoped: q.department !== undefined,
          ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
          format: q.format,
        };
        await bounded(() =>
          audit({ actor: actor!, action: "octa.export.attempt", detail }),
        );
        const filter = {
          from: q.from,
          to: q.to,
          unitKeys: units,
          payor: q.payor,
          casemix: q.casemix,
          base: q.base,
          ...(q.doctor ? { doctor: q.doctor } : {}),
          ...(q.department !== undefined ? { department: q.department } : {}),
          ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
        };
        if (q.format !== "csv") {
          if (!(await authorize())) return;
          const profile = await bounded(async () => {
            const current = await ctx.session(req, res);
            return current ? octaProfile(current.principal) : null;
          });
          if (!profile) return;
          const table = await bounded(() =>
            loadDatasetTable({
              dataset,
              filter,
              patientDetail,
              profile,
              ...(q.columns ? { columns: q.columns } : {}),
              check,
            }),
          );
          check();
          const meta = exportMeta({
            title: definition.label,
            dataset,
            filter,
            status: table.status,
            reason: table.reason,
          });
          const artifact =
            q.format === "pdf"
              ? buildPdf({
                  title: definition.label,
                  meta: meta.slice(1),
                  columns: table.columns,
                  rows: table.rows,
                })
              : buildXlsx({
                  sheetName: definition.label,
                  meta,
                  columns: table.columns,
                  rows: table.rows,
                });
          if (
            artifact.length > MAX_BYTES ||
            (artifact.length * 4) / 3 > MAX_ENCODED_BYTES
          )
            throw new ExportFailure("export_limit_exceeded", 413);
          if (!(await authorize())) return;
          await bounded(() =>
            audit({
              actor: actor!,
              action: "octa.export.release",
              detail: {
                ...detail,
                rowCount: table.rows.length,
                sourceStatus: table.status,
                pagination: "complete",
                consistency: "single-query-source-snapshot-unverified",
              },
            }),
          );
          if (!(await authorize())) return;
          check();
          const scope =
            units.length === 1 ? units[0]! : `${units.length}-units`;
          const reason = table.reason
            ?.replace(/[^\x20-\x7e]/g, "")
            .slice(0, 200);
          res.set({
            "Content-Type":
              q.format === "pdf" ? PDF_CONTENT_TYPE : XLSX_CONTENT_TYPE,
            "Content-Disposition": `attachment; filename="octa-${q.kind}-${scope}-${q.from}-${q.to}.${q.format}"`,
            "X-Content-Type-Options": "nosniff",
            "X-Export-Row-Count": String(table.rows.length),
            "X-Export-Source-Status": table.status,
            "X-Export-Pagination": "complete",
            "X-Export-Consistency": "single-query-source-snapshot-unverified",
            ...(table.status === "partial" && reason
              ? { "X-Export-Reason": reason }
              : {}),
          });
          res.send(artifact);
          return;
        }
        const unitKey = units[0]!;
        const lines = [columns.map(cell).join(",")];
        let count = 0,
          bytes = Buffer.byteLength(lines[0]!) + 5,
          encodedBytes = Buffer.byteLength(JSON.stringify(lines[0]!)) + 7,
          partial = false;
        // Capture once: no cross-page insertion/deletion drift or invented row identity.
        if (!(await authorize())) return;
        const result = await bounded(() =>
          loadExport(filter, q.kind, patientDetail),
        );
        if (
          !result ||
          !Array.isArray(result.rows) ||
          !["available", "partial"].includes(result.status)
        )
          throw new ExportFailure("source_unavailable", 503);
        if (result.rows.length > MAX_ROWS)
          throw new ExportFailure("export_limit_exceeded", 413);
        partial = result.status === "partial";
        for (const raw of result.rows) {
          check();
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw new ExportFailure("source_unavailable", 503);
          const row = raw as Record<string, unknown>;
          if (
            typeof row.unit !== "string" ||
            row.unit.trim().toLowerCase() !==
              UNIT_BY_KEY.get(unitKey)!.captured.toLowerCase() ||
            (q.doctor && row.doctor !== q.doctor) ||
            (q.department !== undefined && row.department !== q.department)
          )
            throw new ExportFailure("source_scope_denied", 403);
          const line = columns
            .map((key) => {
              let value = row[key];
              if (
                key === "date" &&
                value instanceof Date &&
                Number.isFinite(value.getTime())
              ) {
                // pg's DATE parser uses local midnight; UTC conversion shifts IST dates.
                value = [
                  value.getFullYear(),
                  String(value.getMonth() + 1).padStart(2, "0"),
                  String(value.getDate()).padStart(2, "0"),
                ].join("-");
              }
              if (!patientDetail && ["name", "uhid"].includes(key))
                value = null;
              if (
                !patientDetail &&
                ["reason", "bucket"].includes(key) &&
                !["Aged out", "Hospital lost"].includes(String(value))
              )
                value = null;
              if (
                value != null &&
                typeof value !== "string" &&
                typeof value !== "number"
              )
                throw new ExportFailure("source_unavailable", 503);
              return cell(value);
            })
            .join(",");
          bytes += Buffer.byteLength(line) + 2;
          encodedBytes += Buffer.byteLength(JSON.stringify(line)) + 2;
          if (
            ++count > MAX_ROWS ||
            bytes > MAX_BYTES ||
            encodedBytes > MAX_ENCODED_BYTES
          )
            throw new ExportFailure("export_limit_exceeded", 413);
          lines.push(line);
        }
        if (!(await authorize())) return;
        await bounded(() =>
          audit({
            actor: actor!,
            action: "octa.export.release",
            detail: {
              ...detail,
              rowCount: count,
              sourceStatus: partial ? "partial" : "available",
              pagination: "complete",
              consistency: "single-query-source-snapshot-unverified",
            },
          }),
        );
        if (!(await authorize())) return;
        check();
        res.set({
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="octa-${q.kind}-${unitKey}-${q.from}-${q.to}.csv"`,
          "X-Content-Type-Options": "nosniff",
          "X-Export-Row-Count": String(count),
          "X-Export-Source-Status": partial ? "partial" : "available",
          "X-Export-Pagination": "complete",
          "X-Export-Consistency": "single-query-source-snapshot-unverified",
        });
        res.send("\uFEFF" + lines.join("\r\n") + "\r\n");
      } catch (error) {
        const failure =
          error instanceof ExportFailure
            ? error
            : error instanceof DatasetFailure
              ? new ExportFailure(error.code, error.status, error.reason)
              : error instanceof RequestDeadlineError
                ? new ExportFailure(
                    res.destroyed ? "export_cancelled" : "export_timeout",
                    res.destroyed ? 499 : 504,
                  )
                : new ExportFailure("export_unavailable", 503);
        // Failure auditing is best effort within the SAME budget. Never delay the
        // error beyond it or imply that a timed-out audit was durably recorded.
        if (actor) {
          try {
            await bounded(() =>
              audit({
                actor: actor!,
                action: "octa.export.failed",
                detail: { ...detail, reason: failure.code },
              }),
            );
          } catch {
            /* No artifact is released if any required audit fails. */
          }
        }
        if (res.headersSent || res.destroyed) return;
        res.status(failure.status).json({
          error: failure.code,
          ...(failure.reason ? { reason: failure.reason } : {}),
          maxRows: MAX_ROWS,
          maxBytes: MAX_BYTES,
          maxEncodedBytes: MAX_ENCODED_BYTES,
          timeoutMs: TIMEOUT_MS,
        });
      } finally {
        clearTimeout(timer);
        res.off("close", disconnected);
        controller.abort();
      }
    }),
  );
}
