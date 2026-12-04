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
import {
  ageSubsetSchema,
  departmentSchema,
  listQueryFields,
  listRequest,
  narrowingFields,
  narrowingFits,
  narrowingOf,
  pipelineFocusSchema,
  uhidsSchema,
} from "../data/drill-filter.js";
import { UNIT_BY_KEY, groupOfUnit } from "../units.js";
import { SPECIALTIES } from "../data/specialty.js";
import {
  CUSTOM_REPORT,
  CUSTOM_SOURCES,
  DATASET_KEYS,
  DATASETS,
  DatasetFailure,
  exportMeta,
  loadDatasetTable,
  patientCell,
  PATIENT_FIELDS,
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
    /** One member of a split pair, read as the page's sub-filter reads it (units.ts UNIT_GROUPS). */
    split: z.literal(true).optional(),
    from: date,
    to: date,
    payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
    casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
    base: z.enum(["op", "advised"]).default("op"),
    specialty: z.enum(SPECIALTIES).optional(),
    doctor: z.string().trim().min(1).max(200).optional(),
    ageSubset: ageSubsetSchema.optional(),
    department: departmentSchema.optional(),
    /** The Pipeline page's patient list (kind pipelineFocus) only, and always with it. */
    focus: pipelineFocusSchema.optional(),
    ...narrowingFields,
    /** Ticked rows, or those unticked after Select All. Only narrow; audited as a count. */
    uhids: uhidsSchema.optional(),
    exceptUhids: uhidsSchema.optional(),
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
  mountListRoute(app, ctx);
  app.post(
    "/api/octa/actions/export",
    // Room for every ticked UHID of the largest list a file can hold.
    express.json({ limit: "1mb" }),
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
          !narrowingFits(q.kind, q) ||
          (q.kind === "pipelineFocus") !== (q.focus !== undefined) ||
          // A ticked row is a patient: only a patient list, read with patient detail, can have one.
          ((q.uhids !== undefined || q.exceptUhids !== undefined) &&
            (q.kind === "custom" ||
              DATASETS[q.kind].shape !== "patient" ||
              q.patientDetail === false ||
              q.format === "csv")) ||
          (q.kind !== "custom" &&
            (q.customSource !== undefined || q.columns !== undefined)) ||
          (q.split && (units.length !== 1 || !groupOfUnit(units[0]!)?.split))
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
                  ) ||
                  // A split member view is for a viewer who holds the whole pair, as on the page.
                  (q.split &&
                    !groupOfUnit(units[0]!)!.members.every((m) =>
                      profile.unitKeys.includes(m.key),
                    ))
                ? "unit_scope_denied"
                : !payloadPages(profile).includes(page)
                  ? "page_scope_denied"
                  : // Owner decision: the role profile decides, audited below. The principal
                    // flags stay false: assertNonclinicalPrincipal rejects true.
                    patientDetail && !profile.patientDetail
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
          ...(q.split ? { split: true } : {}),
          kind: q.kind,
          page,
          from: q.from,
          to: q.to,
          patientDetail,
          doctorScoped:
            !!q.doctor ||
            q.doctorLabel !== undefined ||
            q.doctorLabels !== undefined ||
            q.listDoctors !== undefined,
          departmentScoped:
            q.department !== undefined ||
            q.deptLabel !== undefined ||
            q.deptLabels !== undefined ||
            q.listDepartments !== undefined,
          ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
          // A focus is the page's own fixed vocabulary, never patient data.
          ...(q.focus ? { focus: q.focus } : {}),
          // Free text stays out of audit details, as for doctor and department.
          ...(q.challenge !== undefined ? { challengeScoped: true } : {}),
          ...(q.procedure !== undefined ? { procedureScoped: true } : {}),
          ...(q.reasonGroup !== undefined ? { reasonGroupScoped: true } : {}),
          ...(q.slm !== undefined ? { slmScoped: true } : {}),
          ...(q.service !== undefined ? { serviceScoped: true } : {}),
          ...(q.payorName !== undefined ? { payorNameScoped: true } : {}),
          ...(q.admissionType !== undefined
            ? { admissionTypeScoped: true }
            : {}),
          ...(q.estimateGiven !== undefined ? { estimateScoped: true } : {}),
          ...(q.leadAge !== undefined ? { leadAgeScoped: true } : {}),
          ...(q.listDepartment !== undefined ? { departmentScoped: true } : {}),
          // A count, never the UHIDs themselves.
          ...(q.uhids !== undefined ? { selectedCount: q.uhids.length } : {}),
          ...(q.exceptUhids !== undefined
            ? { untickedCount: q.exceptUhids.length }
            : {}),
          format: q.format,
        };
        await bounded(() =>
          audit({ actor: actor!, action: "octa.export.attempt", detail }),
        );
        const filter = {
          from: q.from,
          to: q.to,
          unitKeys: units,
          ...(q.split ? { split: true as const } : {}),
          payor: q.payor,
          casemix: q.casemix,
          base: q.base,
          ...(q.specialty && q.specialty !== "All"
            ? { specialty: q.specialty }
            : {}),
          ...(q.doctor ? { doctor: q.doctor } : {}),
          ...(q.department !== undefined ? { department: q.department } : {}),
          ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
          ...(q.focus ? { focus: q.focus } : {}),
          ...narrowingOf(q),
          ...(q.uhids !== undefined ? { uhids: q.uhids } : {}),
          ...(q.exceptUhids !== undefined
            ? { exceptUhids: q.exceptUhids }
            : {}),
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
        const lines = [
          PATIENT_FIELDS.map(([, label]) => cell(label)).join(","),
        ];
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
            // A named doctor can be several spellings of one label; the read resolved which.
            (q.doctor &&
              !(result.doctorSpellings ?? [q.doctor]).some(
                (spelling) =>
                  (result.doctorSpellings
                    ? String(row.doctor).trim().toLowerCase()
                    : row.doctor) ===
                  (result.doctorSpellings
                    ? spelling.trim().toLowerCase()
                    : spelling),
              )) ||
            (q.department !== undefined && row.department !== q.department)
          )
            throw new ExportFailure("source_scope_denied", 403);
          const line = PATIENT_FIELDS.map(([key]) =>
            cell(patientCell(key, row, patientDetail)),
          ).join(",");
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

const listQuery = z.object(listQueryFields).strict();
/**
 * A patient list's filters, sort and tiles, on the drill route's own session, scope, page and audit
 * checks: this strips what that route's query does not know, hands the request to it, and the drill
 * loader picks the additions up. Each one only narrows or orders what the route has authorized.
 */
function mountListRoute(app: express.Express, ctx: OctaContext): void {
  app.get(
    "/api/octa/list/:kind",
    ctx.guarded(async (req, res, next) => {
      const url = new URL(req.url, "http://list");
      const added: Record<string, string> = {};
      for (const key of Object.keys(listQueryFields)) {
        const value = url.searchParams.getAll(key);
        if (value.length > 1)
          return void res.status(400).json({ error: "invalid_query" });
        if (value[0] !== undefined) added[key] = value[0];
        url.searchParams.delete(key);
      }
      const parsed = listQuery.safeParse(added);
      if (!parsed.success)
        return void res.status(400).json({ error: "invalid_query" });
      const { sortBy, sortDir, view, ...narrowing } = parsed.data;
      req.url = `${url.pathname.replace("/api/octa/list/", "/api/octa/drill/")}${url.search}`;
      // Held open until the drill route has answered: this guard's own end cancels its request
      // work, and the forwarded read runs inside it, so returning early killed every list read.
      await new Promise<void>((resolve) => {
        res.once("finish", resolve);
        res.once("close", resolve);
        listRequest.run(
          {
            narrowing,
            ...(sortBy ? { sortBy } : {}),
            ...(sortDir ? { sortDir } : {}),
            ...(view ? { view } : {}),
          },
          () =>
            (
              app as unknown as {
                handle: (
                  a: express.Request,
                  b: express.Response,
                  c: express.NextFunction,
                ) => void;
              }
            ).handle(req, res, next),
        );
      });
    }),
  );
}
