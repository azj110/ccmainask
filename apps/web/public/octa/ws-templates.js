/* global window, setTimeout */
/**
 * Actions workspace: the patient WhatsApp templates the journeys use (lane am-journey-gaps).
 *
 *   #ws/journey-templates   every patient template (the patient_ prefix setting) with our status, Meta's status
 *                           and quality, a wording preview with its fields, its buttons, and the journeys that
 *                           use it; templates a journey uses that cannot be sent now are flagged (playbook K5).
 *                           Admins jump to Settings → WhatsApp → Templates to change them; nothing is edited here.
 *   The ready-made journeys (F5-F11) are listed below with the templates each needs.
 *
 * Reads GET /journeys/templates only. No patient data on this page.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  const ROLES = [
    "group-ceo",
    "cluster-head",
    "review-owner",
    "unit-head",
    "prodigy-admin",
    "marketing",
    "analyst",
    "clinical-lead",
    "medical-director",
  ];
  const allow = (me) => ROLES.includes(me?.role);

  const chip = (text, tone = "neutral", title) =>
    h("span", { class: "ws-chip ws-tone-" + tone, title: title || null }, text);
  const STATUS = {
    approved: ["Approved", "green"],
    paused: ["Paused", "amber"],
    rejected_by_meta: ["Rejected by Meta", "red"],
    submitted: ["With Meta", "blue"],
    draft: ["Draft", "neutral"],
    retired: ["Retired", "grey"],
  };
  const QUALITY = {
    GREEN: ["Quality high", "green"],
    YELLOW: ["Quality medium", "amber"],
    RED: ["Quality low", "red"],
  };
  const statusChip = (s) => {
    const [t, tone] = STATUS[s] || [
      String(s || "Unknown").replace(/_/g, " "),
      "neutral",
    ];
    return chip(t, tone);
  };
  const qualityChip = (q) =>
    q
      ? chip(
          ...(QUALITY[String(q).toUpperCase()] || ["Quality " + q, "neutral"]),
        )
      : chip("Quality not rated", "neutral");

  /** The body with each {{field}} marked, as text nodes (never HTML). */
  function body(text) {
    const out = [];
    const re = /\{\{\s*([a-z_]+)\s*\}\}/g;
    let at = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > at) out.push(text.slice(at, m.index));
      out.push(h("span", { class: "ws-tpl-field" }, "{{" + m[1] + "}}"));
      at = m.index + m[0].length;
    }
    if (at < text.length) out.push(text.slice(at));
    return h("p", { class: "ws-tpl-body" }, out);
  }

  function settingsLink() {
    if (!window.OCTA?.canAccessSettings?.()) return null;
    return ui.button(
      "Change in Settings → WhatsApp → Templates",
      () => {
        ws.leave?.(false);
        window.navTo?.("settings");
        setTimeout(() => window.OCTA_WA?.show?.("templates"), 0);
      },
      { data: { wsOp: "wa-templates" } },
    );
  }

  function card(t, blocked) {
    const quick = (t.buttons || []).filter((b) => b.type === "quick_reply");
    const other = (t.buttons || []).filter((b) => b.type !== "quick_reply");
    return h(
      "li",
      { class: "ws-row ws-tpl", tabindex: "0", data: { wsRow: t.metaName } },
      h(
        "div",
        { class: "ws-row-main" },
        h(
          "div",
          { class: "ws-row-title" },
          h("code", null, t.metaName),
          statusChip(t.status),
          t.metaStatus
            ? chip("Meta: " + String(t.metaStatus).toLowerCase(), "neutral")
            : null,
          qualityChip(t.quality),
          t.sendable
            ? chip("Can be sent", "green")
            : chip("Cannot be sent now", "red"),
          blocked ? chip("A journey needs it", "red") : null,
        ),
        h(
          "div",
          { class: "ws-row-meta" },
          h(
            "span",
            { class: "ws-sub" },
            (t.category || "").toLowerCase() +
              " · " +
              (t.language || "") +
              (t.fields?.length
                ? " · fields: " + t.fields.join(", ")
                : " · no fields"),
          ),
        ),
        body(t.body || ""),
        quick.length || other.length
          ? h(
              "p",
              { class: "ws-chips" },
              quick.map((b) => chip(b.text, "blue", "Quick reply")),
              other.map((b) => chip(b.text + " (" + b.type + ")", "neutral")),
            )
          : h("p", { class: "ws-hint" }, "No buttons."),
        t.usedBy?.length
          ? h(
              "p",
              { class: "ws-hint" },
              "Used by: ",
              t.usedBy.flatMap((j, i) => [
                i ? ", " : "",
                h("a", { href: "#ws/journey/" + j.journeyId }, j.name),
                " (" + j.status + ")",
              ]),
            )
          : h("p", { class: "ws-hint" }, "No journey uses it yet."),
      ),
    );
  }

  function libraryList(items) {
    return h(
      "ul",
      { class: "ws-lib-grid", aria: { label: "Ready-made journeys" } },
      items.map((x) =>
        h(
          "li",
          { class: "ws-card" },
          h(
            "p",
            { class: "ws-row-title" },
            h("b", null, x.playbook + " · " + x.title),
            x.available ? null : chip("Not available", "amber"),
          ),
          h("p", { class: "ws-hint" }, x.when),
          x.missing
            ? h("p", { class: "ws-hint" }, ui.unknown(x.missing))
            : null,
          h(
            "p",
            { class: "ws-chips" },
            x.templates.map((t) =>
              chip(
                t.name,
                t.sendable ? "green" : t.sendable === false ? "red" : "neutral",
                t.status ? "Status: " + t.status : "Templates store not read",
              ),
            ),
          ),
        ),
      ),
    );
  }

  async function render(ctx) {
    const r = await api.journeyTemplates();
    if (!ctx.live()) return;
    if (!r?.ok)
      return ctx.paint(
        ui.emptyState({
          title: "Patient templates are not available.",
          detail: r?.message || "Not available.",
          action: ui.link("All journeys", "#ws/journeys", "ws-btn"),
        }),
      );
    const blocked = new Set(r.blocked || []);
    const head = h(
      "div",
      { class: "ws-actionbar" },
      ui.link("All journeys", "#ws/journeys", "ws-btn"),
      settingsLink(),
    );
    const list = !r.available
      ? ui.emptyState({
          title: "The WhatsApp templates store could not be read.",
          detail: r.reason || "Try again later.",
        })
      : r.templates.length
        ? h(
            "ul",
            { class: "ws-rows" },
            r.templates.map((t) => card(t, blocked.has(t.metaName))),
          )
        : ui.emptyState({
            title: "No patient templates yet.",
            detail:
              "Templates whose name starts with “" +
              r.prefix +
              "_” appear here once an admin adds them in Settings.",
          });
    ctx.paint(
      h(
        "p",
        { class: "ws-lede" },
        "The WhatsApp templates journeys send on the patient number (names starting “" +
          r.prefix +
          "_”, from the settings). A journey can only launch with templates that can be sent.",
      ),
      head,
      blocked.size
        ? ui.banner({
            tone: "red",
            title:
              blocked.size === 1
                ? "A template a journey uses cannot be sent."
                : blocked.size + " templates journeys use cannot be sent.",
            text:
              "Those journeys hold at that step until the template is approved again: " +
              [...blocked].join(", ") +
              ".",
          })
        : null,
      r.missing?.length
        ? ui.banner({
            tone: "amber",
            title: "Journeys use templates the store does not have.",
            text: r.missing.join(", "),
          })
        : null,
      h(
        "section",
        { class: "ws-sec", aria: { labelledby: "ws-tpl-h" } },
        h(
          "div",
          { class: "ws-sec-head" },
          h("h2", { id: "ws-tpl-h" }, "Templates"),
        ),
        list,
      ),
      r.library?.length
        ? h(
            "section",
            { class: "ws-sec", aria: { labelledby: "ws-lib-h" } },
            h(
              "div",
              { class: "ws-sec-head" },
              h("h2", { id: "ws-lib-h" }, "Ready-made journeys"),
              h(
                "p",
                { class: "ws-sec-help" },
                "Start one from the journeys page. Each needs the templates shown.",
              ),
            ),
            libraryList(r.library),
          )
        : null,
    );
  }

  ws.register("journey-templates", {
    title: "Patient templates",
    allow,
    render,
  });
})();
