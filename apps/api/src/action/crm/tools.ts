/**
 * The CRM tools and the confirm hook (lane am-crm-adapter). `crm_change` previews one lead change (or reads a
 * change's status); `crm_transfer` previews a pipeline transfer, reads its progress or resumes it. Both are for
 * leaders; nothing changes until confirm_write spends the preview's token, and confirm_write hands the two
 * operations here (tools/writes.ts, marked block). The adapter is built once per ToolsDeps: attached in tests,
 * from the platform in production (crm/runtime.ts, loaded only when first needed).
 */
import { z } from "zod";
import type { Principal, ToolDefinition } from "../contracts.js";
import { LEADER_ROLES } from "../tools/access.js";
import type { ToolsDeps } from "../tools/deps.js";
import type { Binding } from "../tools/tokens.js";
import {
  CRM_CHANGE_OP,
  CrmService,
  LEAD_CHANGE_TYPES,
  isRefusal,
  writeOutOf,
  type CrmDeps,
} from "./adapter.js";
import { CRM_TRANSFER_OP, Transfers } from "./transfer.js";

export interface Crm {
  adapter: CrmService;
  transfers: Transfers;
}

const attached = new WeakMap<object, Promise<Crm>>();

export function crmOf(deps: CrmDeps): Crm {
  const adapter = new CrmService(deps);
  return { adapter, transfers: new Transfers(adapter) };
}

/** Tests and the dev server: this ToolsDeps uses these CRM deps. */
export function attachCrm(d: ToolsDeps, deps: Omit<CrmDeps, "tools">): Crm {
  const crm = crmOf({ ...deps, tools: d });
  attached.set(d, Promise.resolve(crm));
  return crm;
}

/** The CRM adapter for a ToolsDeps (production: the platform's, built once). */
export function crmFor(d: ToolsDeps): Promise<Crm> {
  let c = attached.get(d);
  if (!c) {
    c = import("./runtime.js").then((m) => m.productionCrm(d));
    attached.set(d, c);
  }
  return c;
}

export const CRM_OPS: readonly string[] = [CRM_CHANGE_OP, CRM_TRANSFER_OP];
export const isCrmOp = (op: string) => CRM_OPS.includes(op);

/** confirm_write's hand-off: a CRM change or a pipeline transfer, checked again and made. */
export async function confirmCrm(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args">,
) {
  const crm = await crmFor(d);
  if (b.operation === CRM_TRANSFER_OP) return crm.transfers.confirmBound(p, b);
  const r = await crm.adapter.confirmBound(p, b);
  return isRefusal(r) ? r : writeOutOf(r);
}

type Def = ToolDefinition<never, ToolsDeps>;
function def<S extends z.ZodType>(
  d: Omit<ToolDefinition<z.infer<S>, ToolsDeps>, "input"> & { input: S },
): Def {
  return d as unknown as Def;
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(80);
const unit = z.string().min(1).max(64);

export const crmChangeTool = def({
  name: "crm_change",
  description:
    // Tightened by am-worklist-ui (tool budget): the change types are in the schema's enum.
    "Preview a CRM change (type) on one lead, or op status (changeId). Token for confirm_write.",
  input: z
    .object({
      op: z.enum(["preview", "status"]).default("preview"),
      type: z.enum(LEAD_CHANGE_TYPES).optional(),
      unitKey: unit.optional(),
      crmLeadId: id.optional(),
      toSlm: id.optional(),
      followUpOn: day.optional(),
      note: z.string().max(1000).optional(),
      outcome: z.string().max(60).optional(),
      due: day.optional(),
      changeId: id.optional(),
    })
    .strict(),
  roles: LEADER_ROLES,
  units: (a) => (a.unitKey ? [a.unitKey] : "all"),
  kind: "write",
  async handler(d, { principal: p }, a) {
    const crm = await crmFor(d);
    if (a.op === "status")
      return a.changeId
        ? crm.adapter.status(p, a.changeId)
        : { ok: false, message: "Give the changeId." };
    if (!a.type || !a.unitKey)
      return { ok: false, message: "Give the type and unitKey." };
    const fields: Record<string, string> = {};
    for (const k of ["toSlm", "followUpOn", "note", "outcome", "due"] as const)
      if (a[k] !== undefined) fields[k] = a[k];
    return crm.adapter.previewFor(p, {
      type: a.type,
      unitKey: a.unitKey,
      crmLeadId: a.crmLeadId ?? null,
      fields,
    });
  },
});

export const crmTransferTool = def({
  name: "crm_transfer",
  description:
    "Move a departed SLM's open leads to another SLM of the unit. op preview (counts; token for confirm_write), progress, resume (runId).",
  input: z
    .object({
      op: z.enum(["preview", "progress", "resume"]),
      unitKey: unit.optional(),
      fromSlm: z.string().min(1).max(120).optional(),
      toSlm: id.optional(),
      runId: id.optional(),
    })
    .strict(),
  roles: LEADER_ROLES,
  units: (a) => (a.unitKey ? [a.unitKey] : "all"),
  kind: "write",
  async handler(d, { principal: p }, a) {
    const crm = await crmFor(d);
    if (a.op === "preview")
      return a.unitKey && a.fromSlm && a.toSlm
        ? crm.transfers.preview(p, {
            unitKey: a.unitKey,
            fromSlm: a.fromSlm,
            toSlm: a.toSlm,
          })
        : { ok: false, message: "Give unitKey, fromSlm and toSlm." };
    if (!a.runId) return { ok: false, message: "Give the runId." };
    return a.op === "resume"
      ? crm.transfers.resume(p, a.runId)
      : crm.transfers.progress(p, a.runId);
  },
});

export const CRM_TOOLS: readonly Def[] = [crmChangeTool, crmTransferTool];
