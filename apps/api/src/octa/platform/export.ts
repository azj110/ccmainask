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

const date = z.iso.date();
const inputSchema = z
  .object({
    format: z.literal("csv"),
    kind: z.enum(["pipeline", "olderOpen", "lost"]),
    unitKey: z.string().min(1).max(64),
    from: date,
    to: date,
    payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
    casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
    base: z.enum(["op", "advised"]).default("op"),
    doctor: z.string().trim().min(1).max(200).optional(),
    ageSubset: ageSubsetSchema.optional(),
    department: departmentSchema.optional(),
    patientDetail: z.boolean().default(false),
  })
  .strict();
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

/** One bounded source read, never DOM rows. No XLSX/PDF dependency is installed.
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
        if (q.ageSubset !== undefined && q.kind !== "pipeline")
          return void res.status(400).json({ error: "invalid_age_subset" });
        if (
          q.from > q.to ||
          Date.parse(q.to) - Date.parse(q.from) > 366 * 86400000
        )
          return void res.status(400).json({ error: "invalid_date_range" });
        const page = q.kind === "lost" ? "conversion" : "pipeline";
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
              : !UNIT_BY_KEY.has(q.unitKey) ||
                  !profile.unitKeys.includes(q.unitKey)
                ? "unit_scope_denied"
                : !payloadPages(profile).includes(page)
                  ? "page_scope_denied"
                  : q.patientDetail &&
                      !(
                        profile.patientDetail &&
                        current.principal.scope.patientDetail &&
                        current.principal.scope.phiExport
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
          unitKey: q.unitKey,
          kind: q.kind,
          page,
          from: q.from,
          to: q.to,
          patientDetail: q.patientDetail,
          doctorScoped: !!q.doctor,
          departmentScoped: q.department !== undefined,
          ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
          format: "csv",
        };
        await bounded(() =>
          audit({ actor: actor!, action: "octa.export.attempt", detail }),
        );
        const lines = [columns.map(cell).join(",")];
        let count = 0,
          bytes = Buffer.byteLength(lines[0]!) + 5,
          encodedBytes = Buffer.byteLength(JSON.stringify(lines[0]!)) + 7,
          partial = false;
        // Capture once: no cross-page insertion/deletion drift or invented row identity.
        if (!(await authorize())) return;
        const result = await bounded(() =>
          loadExport(
            {
              from: q.from,
              to: q.to,
              unitKeys: [q.unitKey],
              payor: q.payor,
              casemix: q.casemix,
              base: q.base,
              ...(q.doctor ? { doctor: q.doctor } : {}),
              ...(q.department !== undefined
                ? { department: q.department }
                : {}),
              ...(q.ageSubset ? { ageSubset: q.ageSubset } : {}),
            },
            q.kind,
            q.patientDetail,
          ),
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
              UNIT_BY_KEY.get(q.unitKey)!.captured.toLowerCase() ||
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
              if (!q.patientDetail && ["name", "uhid"].includes(key))
                value = null;
              if (
                !q.patientDetail &&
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
          "Content-Disposition": `attachment; filename="octa-${q.kind}-${q.unitKey}-${q.from}-${q.to}.csv"`,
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
