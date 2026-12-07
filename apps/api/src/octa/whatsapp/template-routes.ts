import type express from "express";
import { z } from "zod";
import { CATALOGUE, linkBase, SUFFIX_FIELDS } from "./catalogue.js";
import { waHooks } from "./hooks.js";
import {
  countsByStatus,
  createTemplate,
  decideTemplate,
  isTemplateId,
  LIMITS,
  listTemplates,
  loadTemplate,
  loadTrail,
  newVersion,
  onMetaQuality,
  onMetaStatus,
  permissions,
  refreshTemplate,
  retireTemplate,
  sendable,
  submitTemplate,
  updateTemplate,
  useAuditor,
  type Fail,
  type TemplateDoc,
} from "./templates.js";
import type { WaTools } from "./tools.js";
import type { TemplateOurStatus } from "./types.js";

// Other lanes reach templates only through these hooks (hooks.ts), installed when this file loads.
waHooks.templates = {
  sendable,
  onMetaStatus: (event) => onMetaStatus(event),
  onMetaQuality: (event) => onMetaQuality(event),
  countsByStatus,
  async listSendable() {
    const out = [];
    for (const t of await listTemplates()) {
      if (t.liveVersion === null) continue;
      const v = await sendable(t.id);
      if (v)
        out.push({
          templateId: v.templateId,
          version: v.version,
          metaName: v.metaName,
          language: v.language,
        });
    }
    return out;
  },
  samples: async () =>
    Object.fromEntries(CATALOGUE.map((f) => [f.key, f.sample])),
};

const STATUSES: [TemplateOurStatus, ...TemplateOurStatus[]] = [
  "draft",
  "awaiting_admin",
  "rejected_by_admin",
  "with_meta",
  "approved",
  "rejected_by_meta",
  "paused",
  "disabled",
  "retired",
];

// Shapes only; lengths and meaning are checked by validateInput so errors are plain and per field.
const text = z.string().max(4096);
const header = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }).strict(),
  z.object({ type: z.literal("text"), text }).strict(),
  z.object({ type: z.literal("document") }).strict(),
  z.object({ type: z.literal("image") }).strict(),
]);
const button = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("url"),
      text,
      url: text,
      suffixField: z.string().max(64).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("phone"), text, phone: z.string().max(32) })
    .strict(),
  // C3: a quick reply returns its text, or the payload the send gives it.
  z.object({ type: z.literal("quick_reply"), text }).strict(),
]);
const content = {
  language: z.string().max(16),
  category: z.string().max(32),
  header,
  body: text,
  footer: text.optional(),
  buttons: z.array(button).max(10),
};
const createBody = z.object({ name: z.string().max(600), ...content }).strict();
const updateBody = z
  .object({
    value: z.object(content).strict(),
    expectedVersion: z.number().int().min(1),
  })
  .strict();
const versionBody = z
  .object({ expectedVersion: z.number().int().min(1) })
  .strict();
const decideBody = z
  .object({
    expectedVersion: z.number().int().min(1),
    comment: z.string().max(2000).optional(),
  })
  .strict();
const emptyBody = z.object({}).strict();
const listQuery = z.object({ status: z.enum(STATUSES).optional() }).strict();

type Outcome = Fail | { ok: true; doc: TemplateDoc; version: number };

/**
 * Routes for the template builder and its approvals (W2.1–W2.7). Every route on `router` is
 * already behind the admin gate in routes.ts; `tools.caller(res)` says who passed it.
 */
export function templateRoutes(router: express.Router, tools: WaTools): void {
  const { ctx } = tools;
  useAuditor(tools.auditWrite);

  const notFound = (res: express.Response) =>
    void res
      .status(404)
      .json({ error: "not_found", message: "There is no such template." });
  const view = async (doc: TemplateDoc, version: number, userId: string) => ({
    template: doc,
    version,
    trail: await loadTrail(doc.id),
    you: permissions(doc, userId),
  });
  const id = (req: express.Request, res: express.Response) => {
    const value = String(req.params.id ?? "");
    if (isTemplateId(value)) return value;
    notFound(res);
    return null;
  };
  const answer = async (
    res: express.Response,
    r: Outcome,
    userId: string,
    status = 200,
  ) => {
    if (!r.ok)
      return void res.status(r.status).json({
        error: r.error,
        message: r.message,
        ...(r.fields ? { fields: r.fields } : {}),
        ...(r.reason ? { reason: r.reason } : {}),
      });
    res.status(status).json(await view(r.doc, r.version, userId));
  };

  router.get(
    "/catalogue",
    ctx.guarded(async (_req, res) => {
      res.json({
        fields: CATALOGUE,
        suffixFields: SUFFIX_FIELDS,
        linkBase: linkBase() || null,
        limits: LIMITS,
      });
    }),
  );

  router.get(
    "/templates",
    ctx.guarded(async (req, res) => {
      const q = tools.parse(listQuery, req.query, res);
      if (!q) return;
      res.json({ templates: await listTemplates(q.status) });
    }),
  );

  router.post(
    "/templates",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const input = tools.parse(createBody, req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      const { name, ...rest } = input;
      await answer(res, await createTemplate(userId, name, rest), userId, 201);
    }),
  );

  router.get(
    "/templates/:id",
    ctx.guarded(async (req, res) => {
      const t = id(req, res);
      if (!t) return;
      const cur = await loadTemplate(t);
      if (!cur) return notFound(res);
      res.json(await view(cur.doc, cur.version, tools.caller(res).userId));
    }),
  );

  router.put(
    "/templates/:id",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const t = id(req, res);
      if (!t) return;
      const input = tools.parse(updateBody, req.body, res);
      if (!input) return;
      const { userId } = tools.caller(res);
      await answer(
        res,
        await updateTemplate(userId, t, input.value, input.expectedVersion),
        userId,
      );
    }),
  );

  const versioned = (
    path: string,
    act: (
      userId: string,
      id: string,
      expectedVersion: number,
    ) => Promise<Outcome>,
  ) =>
    router.post(
      "/templates/:id/" + path,
      ...tools.body,
      ctx.guarded(async (req, res) => {
        const t = id(req, res);
        if (!t) return;
        const input = tools.parse(versionBody, req.body, res);
        if (!input) return;
        const { userId } = tools.caller(res);
        await answer(res, await act(userId, t, input.expectedVersion), userId);
      }),
    );
  versioned("submit", submitTemplate);
  versioned("versions", newVersion);
  versioned("retire", retireTemplate);

  for (const decision of ["approve", "reject"] as const)
    router.post(
      "/templates/:id/" + decision,
      ...tools.body,
      ctx.guarded(async (req, res) => {
        const t = id(req, res);
        if (!t) return;
        const input = tools.parse(decideBody, req.body, res);
        if (!input) return;
        const { userId } = tools.caller(res);
        await answer(
          res,
          await decideTemplate(
            userId,
            t,
            input.expectedVersion,
            decision,
            input.comment,
          ),
          userId,
        );
      }),
    );

  router.post(
    "/templates/:id/refresh",
    ...tools.body,
    ctx.guarded(async (req, res) => {
      const t = id(req, res);
      if (!t) return;
      if (!tools.parse(emptyBody, req.body ?? {}, res)) return;
      const { userId } = tools.caller(res);
      await answer(res, await refreshTemplate(userId, t), userId);
    }),
  );
}
