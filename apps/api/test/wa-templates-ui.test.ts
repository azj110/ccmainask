// Lane wa-templates: the Templates tab in Settings → WhatsApp (PRD W2.1, W2.3, W2.4, W2.7).
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { CATALOGUE, SUFFIX_FIELDS } from "../src/octa/whatsapp/catalogue.js";
import { LIMITS } from "../src/octa/whatsapp/templates.js";
import { bootApp } from "./octa-interactions-harness.js";

const read = (name: string) =>
  readFileSync(
    new URL("../../web/public/octa/" + name, import.meta.url),
    "utf8",
  );
const adminJs = read("wa-admin.js");
const templatesJs = read("wa-templates.js");
const tick = () => new Promise((r) => setTimeout(r, 0));

const version = (over: Record<string, unknown> = {}) => ({
  templateId: "t_00000000000000aa",
  version: 1,
  metaName: "unit_alert",
  language: "en",
  category: "utility",
  header: { type: "text", text: "Daily <alert>" },
  body: "Hi {{first_name}}, {{unit}} is at {{kpi_value}} today.",
  buttons: [{ type: "url", text: "Open", url: "https://cc.example.com/octa" }],
  fields: ["first_name", "unit", "kpi_value"],
  status: "awaiting_admin",
  madeBy: "boss",
  madeAt: "2026-11-30T05:30:00.000Z",
  ...over,
});
const view = (you: Record<string, boolean>, over = {}) => ({
  template: {
    id: "t_00000000000000aa",
    name: "unit_alert",
    createdBy: "boss",
    createdAt: "2026-11-30T05:30:00.000Z",
    versions: [version(over)],
  },
  version: 2,
  trail: [
    {
      at: "2026-11-30T05:30:00.000Z",
      by: "boss",
      action: "submitted",
      version: 1,
      status: "awaiting_admin",
    },
  ],
  you: {
    canEdit: false,
    canSubmit: false,
    canDecide: false,
    isMaker: false,
    canNewVersion: false,
    canRefresh: false,
    canRetire: true,
    ...you,
  },
});

function boot(
  answers: (
    path: string,
    options?: { method?: string; body?: string },
  ) => unknown,
) {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  const ui = bootApp(undefined, {
    canAccessSettings: () => true,
    request: async (
      path: string,
      options: { method?: string; body?: string } = {},
    ) => {
      calls.push({
        path,
        method: options.method ?? "GET",
        ...(options.body ? { body: JSON.parse(options.body) } : {}),
      });
      if (path === "/api/octa/whatsapp/switch")
        return { value: { enabled: false }, version: 0 };
      if (path === "/api/octa/whatsapp/catalogue")
        return {
          fields: CATALOGUE,
          suffixFields: SUFFIX_FIELDS,
          linkBase: "https://cc.example.com",
          limits: LIMITS,
        };
      const a = answers(path, options);
      if (a instanceof Error) throw a;
      return a;
    },
  });
  runInContext(adminJs, ui.context);
  runInContext(templatesJs, ui.context);
  ui.run("renderSettings()");
  ui.run("OCTA_WA.show('templates')");
  const panel = () => ui.node("wa-panel").innerHTML as string;
  return { ...ui, calls, panel };
}

describe("W2.7 Templates tab: the list", () => {
  it("lists templates with escaped values and a status filter", async () => {
    const { panel, run, calls } = boot((path) =>
      path.startsWith("/api/octa/whatsapp/templates")
        ? {
            templates: [
              {
                id: "t_00000000000000aa",
                name: "unit_<b>alert",
                version: 2,
                liveVersion: 1,
                metaName: "unit_alert_v2",
                category: "utility",
                language: "en",
                status: "awaiting_admin",
                metaStatus: null,
                metaReason: null,
                quality: "GREEN",
                updatedAt: "2026-11-30T05:30:00.000Z",
                updatedBy: "boss",
              },
            ],
          }
        : {},
    );
    await tick();
    await tick();
    const html = panel();
    expect(html).toContain("unit_&lt;b&gt;alert");
    expect(html).not.toContain("unit_<b>alert");
    expect(html).toContain("Waiting for admin approval");
    expect(html).toContain("(v1 in use)");
    expect(html).toContain('id="wa-tpl-filter"');
    run("OCTA_WA_TEMPLATES.filter('approved')");
    await tick();
    expect(calls.at(-1)!.path).toBe(
      "/api/octa/whatsapp/templates?status=approved",
    );
    run("OCTA_WA_TEMPLATES.filter('<script>')");
    await tick();
    expect(calls.at(-1)!.path).toBe("/api/octa/whatsapp/templates");
  });
});

describe("W2.1, W2.3 builder and live preview", () => {
  it("inserts catalogue values by button and previews them with samples", async () => {
    const { panel, run, node } = boot(() => ({ templates: [] }));
    await tick();
    run("OCTA_WA_TEMPLATES.create()");
    await tick();
    const html = panel();
    for (const f of CATALOGUE)
      expect(html).toContain("+ " + f.label.replace("'", "&#39;"));
    expect(html).toContain('id="wa-tpl-preview"');
    run("OCTA_WA_TEMPLATES.set('body', 'Hi <i>team</i>, ')");
    run("OCTA_WA_TEMPLATES.insert('unit')");
    expect(node("wa-tpl-body").value).toBe("Hi <i>team</i>, {{unit}}");
    run("OCTA_WA_TEMPLATES.insert('kpi_value')");
    const preview = node("wa-tpl-preview").innerHTML as string;
    expect(preview).toContain("<b>Hitech City</b>");
    expect(preview).toContain("<b>18.4%</b>");
    expect(preview).toContain("&lt;i&gt;team&lt;/i&gt;");
    expect(node("wa-tpl-count-body").textContent).toBe(
      "Hi <i>team</i>, {{unit}}{{kpi_value}}".length + " / 1024",
    );
  });
  it("puts the inserted value into the body the server receives", async () => {
    const { run, calls } = boot((path, o) =>
      o?.method === "POST"
        ? view({ isMaker: true, canSubmit: true }, { status: "draft" })
        : { templates: [] },
    );
    await tick();
    run("OCTA_WA_TEMPLATES.create()");
    run("OCTA_WA_TEMPLATES.set('name', 'unit_alert')");
    run("OCTA_WA_TEMPLATES.set('body', 'Today ')");
    run("OCTA_WA_TEMPLATES.insert('unit')");
    run("OCTA_WA_TEMPLATES.set('body', 'Today {{unit}} is up.')");
    run("OCTA_WA_TEMPLATES.addButton('url')");
    run("OCTA_WA_TEMPLATES.setButton(0, 'text', 'Open')");
    await run("OCTA_WA_TEMPLATES.save()");
    const sent = calls.find((c) => c.method === "POST")!;
    expect(sent.path).toBe("/api/octa/whatsapp/templates");
    expect(sent.body).toEqual({
      name: "unit_alert",
      language: "en",
      category: "utility",
      header: { type: "none" },
      body: "Today {{unit}} is up.",
      buttons: [{ type: "url", text: "Open", url: "https://cc.example.com/" }],
    });
  });
  it("adds a reply button (C3) that the server receives as a quick reply", async () => {
    const { run, calls, panel, node } = boot((path, o) =>
      o?.method === "POST"
        ? view({ isMaker: true, canSubmit: true }, { status: "draft" })
        : { templates: [] },
    );
    await tick();
    run("OCTA_WA_TEMPLATES.create()");
    expect(panel()).toContain("+ Add reply button");
    run("OCTA_WA_TEMPLATES.set('name', 'staff_new_action')");
    run("OCTA_WA_TEMPLATES.set('body', 'A new action for you.')");
    run("OCTA_WA_TEMPLATES.addButton('quick_reply')");
    run("OCTA_WA_TEMPLATES.setButton(0, 'text', 'Accept')");
    run("OCTA_WA_TEMPLATES.addButton('quick_reply')");
    run("OCTA_WA_TEMPLATES.setButton(1, 'text', 'Discuss')");
    expect(panel()).toContain("Reply button");
    expect(node("wa-tpl-preview").innerHTML).toContain("↩ Accept");
    await run("OCTA_WA_TEMPLATES.save()");
    const sent = calls.find((c) => c.method === "POST")!;
    expect((sent.body as { buttons: unknown }).buttons).toEqual([
      { type: "quick_reply", text: "Accept" },
      { type: "quick_reply", text: "Discuss" },
    ]);
  });
  it("shows the server's errors next to each field", async () => {
    const refused = Object.assign(new Error("bad"), {
      status: 400,
      body: {
        error: "invalid",
        message: "Some fields need fixing.",
        fields: {
          body: "The message is 1030 characters; WhatsApp allows 1024.",
        },
      },
    });
    const { run, panel } = boot((_p, o) =>
      o?.method === "POST" ? refused : { templates: [] },
    );
    await tick();
    run("OCTA_WA_TEMPLATES.create()");
    await run("OCTA_WA_TEMPLATES.save()");
    expect(panel()).toContain(
      "The message is 1030 characters; WhatsApp allows 1024.",
    );
    expect(panel()).toContain("Some fields need fixing.");
  });
});

describe("W2.4 the approval panel", () => {
  it("hides approve and reject from the maker", async () => {
    const { run, panel } = boot(() => view({ isMaker: true }));
    await tick();
    await run("OCTA_WA_TEMPLATES.open('t_00000000000000aa')");
    expect(panel()).not.toContain("Approve and send to Meta");
    expect(panel()).toContain("Waiting for an admin");
    expect(panel()).toContain("Daily &lt;alert&gt;");
  });
  it("lets another admin approve or reject with a comment", async () => {
    const { run, panel, node, calls } = boot((_p, o) =>
      o?.method === "POST"
        ? view(
            {},
            {
              status: "rejected_by_admin",
              decidedBy: "boss2",
              decisionComment: "Fix <it>",
            },
          )
        : view({ canDecide: true }),
    );
    await tick();
    await run("OCTA_WA_TEMPLATES.open('t_00000000000000aa')");
    expect(panel()).toContain("Approve and send to Meta");
    node("wa-tpl-comment").value = "Fix <it>";
    await run("OCTA_WA_TEMPLATES.decide('reject')");
    expect(calls.at(-1)).toEqual({
      path: "/api/octa/whatsapp/templates/t_00000000000000aa/reject",
      method: "POST",
      body: { expectedVersion: 2, comment: "Fix <it>" },
    });
    expect(panel()).toContain("Rejected by admin");
    expect(panel()).toContain("Fix &lt;it&gt;");
  });
});
