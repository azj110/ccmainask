import { z } from "zod";
import type { Item } from "./store.js";
import { LEGACY_UNIT_CLUSTER } from "../units.js";

export type EffectiveValue<T> = {
  value: T | null;
  state: "configured" | "unset";
  /** Only explicit version-bound Admin target approval activates consumers. */
  approval: "not_recorded" | "approved";
  version: number | null;
  scope: string | null;
};
const fraction = z.number().min(0).max(1);
const nonnegative = z.number().nonnegative();
// Explicit units: settings UI already stores engine percentages as fractions.
const TARGETS = {
  COMPLIANCE_TARGET: ["fraction", "compliance"],
  ADVISED_TARGET: ["fraction", "conversion"],
  ADVISED_TO_IP_TARGET: ["fraction", "conversion"],
  // KPI sheet benchmark: OP to IP (with ER), K20, on the OP base.
  OPIP_TARGET: ["fraction", "conversion"],
  // Spec v2 D-33: HIS admissions per unit per month, a count; a scope sums its units' targets.
  ADMISSION_VOLUME_TARGET: ["count", "conversion"],
  COMPLIANCE_RED: ["fraction", "compliance"],
  COMPLIANCE_EXCELLENT: ["fraction", "compliance"],
  ADVISED_NORM_LOW: ["fraction", "conversion"],
  ADVISED_NORM_HIGH: ["fraction", "conversion"],
  T_STALE: ["days", "pipeline"],
  ESTIMATE_SLA_H: ["hours", "pipeline"],
  TAGGING_SLA_H: ["hours", "pipeline"],
  AVG_REALISATION_L: ["lakh", "conversion"],
  WONPCT_COACH_GAP: ["multiple", "slm"],
  // Rule-family bands. Each family stays neutral until all of its bands are approved.
  CONVM_RED: ["fraction", "conversion"],
  CONVM_OK: ["fraction", "conversion"],
  CONVM_EXCELLENT: ["fraction", "conversion"],
  ATTRIB_RED: ["fraction", "conversion"],
  ATTRIB_OK: ["fraction", "conversion"],
  ATTRIB_EXCELLENT: ["fraction", "conversion"],
  OPIP_BAND_LOW: ["fraction", "conversion"],
  OPIP_BAND_HIGH: ["fraction", "conversion"],
  STALE_RED: ["fraction", "pipeline"],
  STALE_WARN: ["fraction", "pipeline"],
  STALE_EXCELLENT: ["fraction", "pipeline"],
  EST_RED: ["fraction", "pipeline"],
  EST_WARN: ["fraction", "pipeline"],
  EST_EXCELLENT: ["fraction", "pipeline"],
  TAG_RED: ["fraction", "pipeline"],
  TAG_WARN: ["fraction", "pipeline"],
  TAG_EXCELLENT: ["fraction", "pipeline"],
  NA_RED: ["fraction", "slm"],
  NA_WARN: ["fraction", "slm"],
  NA_EXCELLENT: ["fraction", "slm"],
  COACH_RED: ["multiple", "slm"],
  COACH_WARN: ["multiple", "slm"],
  COACH_EVEN: ["multiple", "slm"],
  LOSTC_RED: ["fraction", "conversion"],
  LOSTC_WARN: ["fraction", "conversion"],
  ORG_WARN: ["fraction", "slm"],
  ORG_EXCELLENT: ["fraction", "slm"],
  LEAK_RED_L: ["lakh", "compliance"],
  MISSED_RED_N: ["count", "compliance"],
  ESCALATION_AGE: ["days", "pipeline"],
  ER_ORIGIN_DOMINANCE: ["fraction", "slm"],
  TREND_EPS: ["fraction", "conversion"],
  SVC_TARGET_OPP: ["fraction", "conversion"],
  SVC_TARGET_PET: ["fraction", "conversion"],
  SVC_TARGET_CT: ["fraction", "conversion"],
  SVC_TARGET_MRI: ["fraction", "conversion"],
  SVC_TARGET_PHARM: ["fraction", "conversion"],
} as const;
const SERVICES = [
  "ct",
  "mri",
  "pet",
  "linac",
  "pharmacy",
  "lab",
  "usg",
  "opp",
  "procedure",
] as const;
// One owner per unit and metric (PRD). OPP and LINAC stay out: launch excludes them.
const OWNER_PAGES = {
  capture: "compliance",
  advisory: "conversion",
  conversion: "conversion",
  pet: "conversion",
  ct: "conversion",
  mri: "conversion",
  pharm: "conversion",
  lab: "conversion",
  opp: "conversion",
  linac: "conversion",
  pipeline: "pipeline",
};
export const ownerSchema = z.object({
  name: z.string().max(128),
  role: z.string().max(128),
  title: z.string().max(128).optional(),
  email: z.union([z.email().max(254), z.literal("")]).optional(),
});
const servicePages = new Set([
  "command-center",
  "settings",
  "conversion",
  "advised",
  "doctor",
]);
const referencePages = new Set([
  "command-center",
  "settings",
  "conversion",
  "pipeline",
  "slm",
]);

/** Read only the namespaces projected on this page; never expose raw settings. */
export function configurationKeys(page: string) {
  return [
    "targets",
    "clusters",
    "octaStatusBands",
    ...(servicePages.has(page) ? ["serviceWindows", "capabilities"] : []),
    ...(referencePages.has(page) ? ["arpd"] : []),
    ...(page !== "doctor" && page !== "reports" ? ["octaMetricOwners"] : []),
  ];
}
function object(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid effective configuration");
  return value as Record<string, unknown>;
}
function effective<T>(
  value: unknown,
  schema: z.ZodType<T>,
  record: Item | undefined,
  scope: string | null,
): EffectiveValue<T> {
  if (value === undefined)
    return {
      value: null,
      state: "unset",
      approval: "not_recorded",
      version: record ? Number(record.version) : null,
      scope: null,
    };
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("invalid effective configuration");
  return {
    value: parsed.data,
    state: "configured",
    approval: "not_recorded",
    version: Number(record!.version),
    scope,
  };
}

export function validTargets(value: unknown) {
  const data = object(value);
  return Object.entries(data).every(([key, raw]) => {
    const unit = TARGETS[key as keyof typeof TARGETS]?.[0];
    const schema = unit === "fraction" ? fraction : nonnegative;
    return (typeof raw === "number" ? [raw] : Object.values(object(raw))).every(
      (v) => schema.safeParse(v).success,
    );
  });
}

/** Approval is bound to the exact saved version; legacy records stay references. */
export function targetApproval(record: Item | undefined) {
  if (!record || record.approval === undefined) return false;
  const parsed = z
    .object({
      state: z.enum(["approved", "revoked"]),
      version: z.number().int().positive(),
      actor: z.string().min(1),
      at: z.iso.datetime(),
    })
    .strict()
    .safeParse(record.approval);
  if (
    !parsed.success ||
    parsed.data.version !== record.version ||
    parsed.data.actor !== record.updatedBy ||
    parsed.data.at !== record.updatedAt
  )
    throw new Error("invalid target approval");
  return parsed.data.state === "approved";
}

/** Internal projection of validated records. Use the actor-authorizing resolver in platform-routes. */
export function normalizeConfiguration(
  records: Record<string, Item | undefined>,
  input: { page: string; unitKey: string; clusterKey: string },
) {
  const approved = targetApproval(records.targets);
  // A value saved at the unit's cluster before the two clusters (2026-12-05) still applies, after
  // the new cluster's own.
  const legacy = LEGACY_UNIT_CLUSTER[input.unitKey];
  const scopes = [
    input.unitKey,
    input.clusterKey,
    ...(legacy && legacy !== input.clusterKey ? [legacy] : []),
    "group",
  ];
  const visible = (page: string) =>
    ["command-center", "settings", page].includes(input.page);
  // Scope-major settings inherit each field; an invalid narrow override never falls back.
  const field = <T>(
    namespace: string,
    key: string,
    schema: z.ZodType<T>,
    flat = false,
  ) => {
    const record = records[namespace],
      data = object(record?.value);
    for (const scope of scopes) {
      const values = object(data[scope]);
      if (Object.hasOwn(values, key))
        return effective(values[key], schema, record, scope);
    }
    return effective(
      flat && Object.hasOwn(data, key) ? data[key] : undefined,
      schema,
      record,
      "group",
    );
  };
  const targets = Object.fromEntries(
    Object.entries(TARGETS)
      .filter(([, [, page]]) => visible(page))
      .map(([key, [unit]]) => {
        const record = records.targets;
        const raw = object(record?.value)[key];
        const scoped =
          typeof raw === "object" && raw !== null ? object(raw) : null;
        const scope = scoped
          ? (scopes.find((s) => Object.hasOwn(scoped, s)) ?? null)
          : "group";
        return [
          key,
          {
            ...effective(
              scoped ? (scope ? scoped[scope] : undefined) : raw,
              unit === "fraction" ? fraction : nonnegative,
              record,
              scope,
            ),
            approval:
              approved && (scoped ? scope !== null : raw !== undefined)
                ? ("approved" as const)
                : ("not_recorded" as const),
            unit,
          },
        ];
      }),
  );
  // Status-band editor stores percent-of-target, unlike engine fractions above.
  const statusBands = Object.fromEntries(
    ["on", "watch"].map((key) => {
      const v = field("octaStatusBands", key, nonnegative, true);
      return [
        key,
        {
          ...v,
          value: v.value === null ? null : v.value / 100,
          unit: "fraction-of-target" as const,
        },
      ];
    }),
  );
  if (
    statusBands.on!.value !== null &&
    statusBands.watch!.value !== null &&
    statusBands.watch!.value > statusBands.on!.value
  )
    throw new Error("invalid status band ordering");
  const serviceWindows = Object.fromEntries(
    (servicePages.has(input.page) ? SERVICES : []).map((key) => [
      key,
      {
        ...field("serviceWindows", key, z.number().int().min(1).max(365)),
        unit: "days" as const,
      },
    ]),
  );
  const capabilities = servicePages.has(input.page)
    ? {
        pet: field("capabilities", "pet", z.boolean()),
        linac: field("capabilities", "linac", z.boolean()),
        oppServiceIds: field(
          "capabilities",
          "oppServiceIds",
          z.array(z.string().min(1).max(64)).max(1000),
        ),
      }
    : {};
  const arpdData = object(records.arpd?.value);
  const arpd = Object.fromEntries(
    (referencePages.has(input.page)
      ? [
          ...new Set(
            scopes.flatMap((scope) => Object.keys(object(arpdData[scope]))),
          ),
        ]
      : []
    ).map((department) => [
      department,
      { ...field("arpd", department, nonnegative), unit: "INR" as const },
    ]),
  );
  const owners = Object.fromEntries(
    Object.entries(OWNER_PAGES)
      .filter(([, page]) => visible(page))
      .map(([key]) => [key, field("octaMetricOwners", key, ownerSchema, true)]),
  );
  return {
    unitKey: input.unitKey,
    clusterKey: input.clusterKey,
    page: input.page,
    targetApproved: approved,
    versions: Object.fromEntries(
      Object.entries(records).map(([key, record]) => [
        key,
        record ? Number(record.version) : null,
      ]),
    ),
    targets,
    statusBands,
    serviceWindows,
    capabilities,
    arpd,
    owners,
  };
}
export type EffectiveConfiguration = ReturnType<typeof normalizeConfiguration>;
