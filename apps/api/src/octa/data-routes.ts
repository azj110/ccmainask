import { requestWait } from "@aster/runtime";
import type express from "express";
import { z } from "zod";
import type { OctaContext } from "./context.js";
import {
  audit,
  octaProfile,
  resolveEffectiveConfiguration,
  ConfigurationForbiddenError,
} from "./platform-routes.js";
import type { Item } from "./platform/store.js";
import type { EffectiveConfiguration } from "./platform/configuration.js";
import { UNIT_BY_KEY } from "./units.js";
import { loadMetrics } from "./data/engine.js";
import {
  ageSubsetSchema,
  departmentSchema,
  type DrillFilter,
} from "./data/drill-filter.js";
import { loadDrill } from "./data/drill.js";
import { buildPagePayload, payloadPages } from "./data/projection.js";

const date = z
  reasonGroupSchema,
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      Number.isFinite(Date.parse(s)) &&
import {
  loadSection,
  SECTION_PAGES,
  type SectionPage,
} from "./data/sections.js";
      new Date(s).toISOString().slice(0, 10) === s,
  );
const fields = {
  from: date.optional(),
  to: date.optional(),
  unit: z.string().min(1).max(100).optional(),
  payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
  casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
  base: z.enum(["op", "advised"]).default("op"),
  period: z.enum(["MoM", "QoQ", "YoY", "off"]).default("MoM"),
};
const common = z.object(fields).strict();
const doctorQuery = common
  .extend({ name: z.string().trim().min(1).max(200).optional() })
  .strict();
const drillQuery = common
  .extend({
    ageSubset: ageSubsetSchema.optional(),
    department: departmentSchema.optional(),
    doctor: z.string().trim().min(1).max(200).optional(),
    page: z
      .string()
      .regex(/^[1-9]\d{0,4}$/)
      .default("1"),
    pageSize: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .refine((s) => Number(s) <= 500)
      .default("100"),
    reasonGroup: reasonGroupSchema.optional(),
  })
  .strict();
const kinds = new Set([
  "recon",
  "lost",
  "neverCalled",
  "pipeline",
  "olderOpen",
  "calls",
  "converted",
]);

/** All source reads are session scoped and audit-gated; query values never grant access. */
export function mountOctaData(app: express.Express, ctx: OctaContext): void {
  for (const mode of ["payload", "doctor", "drill", "section"] as const) {
    const path =
      mode === "drill"
        ? "/api/octa/drill/:kind"
        : mode === "section"
          ? "/api/octa/section/:section"
          : `/api/octa/${mode}`;
    app.get(
      path,
      ctx.guarded(async (req, res) => {
        res.set("Cache-Control", "private, no-store");
        const session = await requestWait(() => ctx.session(req, res));
        if (!session) return;
        const resolved = await requestWait(() =>
          octaProfile(session.principal),
        );
        // Owner decision: names and UHIDs show to authorized roles, audited below.
        // The role and unit checks here decide it. The nonclinical principal cannot
        // carry scope.patientDetail: assertNonclinicalPrincipal rejects it at login.
        const profile = resolved;
        const parsed = (
          mode === "drill"
            ? drillQuery
            : mode === "doctor"
              ? doctorQuery
              : common
        ).safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({ error: "invalid_query" });
          return;
        }
        const q = parsed.data;
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        const from = q.from ?? today.slice(0, 8) + "01",
          to = q.to ?? today;
        if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) {
          res.status(400).json({ error: "invalid_date_range", maxDays: 367 });
          return;
        }
        const allowed = profile.unitKeys.filter((k) => UNIT_BY_KEY.has(k));
        const selected = q.unit ? [q.unit] : [...new Set(allowed)];
        let doctor =
          mode === "doctor" && "name" in q
            ? q.name
            : "doctor" in q
              ? q.doctor
              : undefined;
        if (profile.role === "doctor") {
          if (
            !profile.doctorName ||
            (doctor && doctor !== profile.doctorName)
          ) {
            res.status(403).json({ error: "doctor_scope_denied" });
            return;
          }
          doctor = profile.doctorName;
        }
        if (mode === "doctor" && !doctor) {
          res.status(400).json({ error: "doctor_name_required" });
          return;
        }
        if (!selected.length || selected.some((k) => !allowed.includes(k))) {
          res.status(403).json({ error: "unit_scope_denied" });
          return;
        }
        const kind = String(req.params.kind ?? "");
        if (
          mode === "drill" &&
          (!kinds.has(kind) ||
            ("department" in q &&
              q.department !== undefined &&
              (selected.length !== 1 ||
                !["pipeline", "olderOpen", "lost"].includes(kind))) ||
            ("ageSubset" in q &&
              q.ageSubset !== undefined &&
              kind !== "pipeline") ||
            ("reasonGroup" in q &&
              q.reasonGroup !== undefined &&
              kind !== "lost"))
        ) {
          res.status(400).json({ error: "invalid_drill_kind" });
          return;
        }
        // Role defaults are a ceiling; stored page ticks never grant a new role.
        const pages = payloadPages(profile);
        const drillPage: Record<string, string> = {
          recon: "compliance",
          lost: "conversion",
          pipeline: "pipeline",
          olderOpen: "pipeline",
          neverCalled: "slm",
          calls: "slm",
          converted: "slm",
        };
        const requiredPage =
          profile.role === "doctor" || mode === "doctor"
            ? "doctor"
            : mode === "drill"
              ? drillPage[kind]!
              : mode === "section"
                ? section
                : undefined;
        if (!pages.length || (requiredPage && !pages.includes(requiredPage))) {
          res.status(403).json({ error: "page_scope_denied" });
          return;
        }
        // Resolve before any source access. Each resolution rechecks the current
        // profile; persisted settings never constitute business approval.
        const configuration: EffectiveConfiguration[] = [];
        if (mode === "payload") {
          try {
            const recordsRead = new Map<string, Item | undefined>();
            for (const unitKey of selected)
              for (const page of pages)
                configuration.push(
                  await requestWait(() =>
                    resolveEffectiveConfiguration(
                      { actor: session.principal, unitKey, page },
                      recordsRead,
                    ),
                  ),
                );
          } catch (error) {
            res
              .status(error instanceof ConfigurationForbiddenError ? 403 : 503)
              .json({
                error:
                  error instanceof ConfigurationForbiddenError
                    ? "configuration_scope_denied"
                    : "configuration_unavailable",
              });
            return;
          }
        }
        const filter: DrillFilter = {
          from,
          to,
          unitKeys: selected,
          payor: q.payor,
          casemix: q.casemix,
          base: q.base,
          ...(typeof doctor === "string" ? { doctor } : {}),
          ...("department" in q && q.department !== undefined
            ? { department: departmentSchema.parse(q.department) }
            : {}),
          ...("ageSubset" in q && q.ageSubset !== undefined
            ? { ageSubset: ageSubsetSchema.parse(q.ageSubset) }
            : {}),
        };
        const page = "page" in q ? Number(q.page) : 1,
          pageSize = "pageSize" in q ? Number(q.pageSize) : 100;
        // No patient values, doctor names, raw queries, or notes in audit details.
        const detail = {
          unitKeys: sourceUnits,
          from,
          to,
          role: profile.role,
          doctorScoped: !!doctor,
          departmentScoped: filter.department !== undefined,
          ...(filter.ageSubset ? { ageSubset: filter.ageSubset } : {}),
          ...(mode === "drill"
            ? { kind, page, pageSize, patientDetail: profile.patientDetail }
            : {}),
        };
        await requestWait(() =>
          audit({
            actor: session.principal.userId,
            action: `octa.${mode}.read`,
            detail,
          }),
        );
        if (mode === "drill") {
          const result = await requestWait(() =>
            loadDrill(
              {
                ...filter,
                unitKeys:
                  filter.department === undefined ? sourceUnits : selected,
              },
              kind,
              page,
              pageSize,
              profile.patientDetail,
            ),
          );
          await requestWait(() =>
            audit({
              actor: session.principal.userId,
        const detailLevel = "detail" in q ? q.detail : "full";
        const section = String(req.params.section ?? "");
        if (
          mode === "section" &&
          !SECTION_PAGES.includes(section as SectionPage)
        ) {
          res.status(400).json({ error: "invalid_section" });
          return;
        }
              action: "octa.drill.result",
              detail: {
                ...detail,
                rows: result.rows.length,
                status: result.status,
              },
            }),
          );
          // Storage/source awaits can outlive a unit/page/PHI revocation.
          // Recheck after the result audit, immediately before disclosure.
          const current = await requestWait(() => ctx.session(req, res));
          if (!current) return;
          const fresh = await requestWait(() => octaProfile(current.principal));
          if (
            current.principal.userId !== session.principal.userId ||
            fresh.role !== profile.role ||
            sourceUnits.some((key) => !fresh.unitKeys.includes(key)) ||
            !payloadPages(fresh).includes(requiredPage!) ||
            (fresh.role === "doctor" && fresh.doctorName !== doctor) ||
            (profile.patientDetail && !fresh.patientDetail)
          ) {
            res.status(403).json({ error: "drill_scope_revoked" });
            return;
          }
          res.json({
            ...result,
            status:
              result.status === "unavailable"
                ? "source_unavailable"
                : result.status,
          });
          return;
        }
        let result: Awaited<ReturnType<typeof loadMetrics>>;
        try {
          result = await requestWait(() =>
            loadMetrics(filter, mode === "payload"),
          );
        } catch {
        // Page tables are unit-wide; a doctor's scope is his own patients only.
        if (mode === "section" && profile.role === "doctor") {
          res.status(403).json({ error: "page_scope_denied" });
          return;
        }
          res.status(503).json({ error: "source_unavailable" });
          return;
        }
        if (mode === "doctor") {
          res.json({
            schemaVersion: "v21.1",
            asOf: result.generatedAt,
            name: doctor,
            window: { from, to },
            status: result.units.some((u) =>
              Object.entries(u.metrics).some(
                ([id, m]) =>
                  id.startsWith("D") &&
                  ["available", "partial"].includes(m.status),
              ),
            )
              ? "partial"
              : "source_unavailable",
            units: result.units
              .filter((u) => selected.includes(u.key))
              .map((u) => ({
                key: u.key,
                name: u.label,
        // COPC conversion is part of Banjara (2026-11-01 decision 2). Load it with
        // Banjara only when this user is authorized for COPC; never widen scope.
        const copc = UNITS.find((u) => u.conversionInto === "banjara")!.key;
        const sourceUnits =
          selected.includes("banjara") &&
          !selected.includes(copc) &&
          allowed.includes(copc)
            ? [...selected, copc]
            : selected;
                metrics: Object.fromEntries(
                  Object.entries(u.metrics)
                    .filter(
                      ([id]) =>
                        id.startsWith("D") &&
                        (id !== "D9" || offersPet.get(u.key)),
                    )
                    .map(([id, m]) => [
                      id,
                      {
                        ...m,
                        status: [
                          "available",
                          "partial",
                          "no-data",
                          "dropped",
                          "rolled-up",
                        ].includes(m.status)
                          ? m.status
                          : "source_unavailable",
                      },
                    ]),
                ),
              })),
            procedureMix: null,
            comparison: null,
          });
          return;
        }
          ...("reasonGroup" in q && q.reasonGroup !== undefined
            ? { reasonGroup: reasonGroupSchema.parse(q.reasonGroup) }
            : {}),
        // Role ceilings apply even without explicit page ticks (including doctors).
        res.json(
          buildPagePayload(
            result,
            filter,
            profile,
            q.period,
            today,
        if (mode === "section") {
          let body;
          try {
            body = await requestWait(() =>
              loadSection(section as SectionPage, {
                ...filter,
                unitKeys: sourceUnits,
              }),
            );
          } catch {
            res.json({
              schemaVersion: "v21.1",
              section,
              status: "source_unavailable",
              patch: {},
              available: [],
              unavailable: { [section]: "Source not available" },
            });
            return;
          }
          res.json(body);
          return;
        }
            configuration,
          ),
        );
      }),
    );
  }
}
