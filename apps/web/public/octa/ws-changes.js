/* global window, crypto, URLSearchParams */
/*
 * Changes (lane am-admin-gaps, PRD Phase 4 "Website pages: Changes, with history and status"). Every CRM change
 * request in the viewer's units: what was asked, how it was made (API, robot or by hand), whether the CRM shows
 * it, and the ticket Prodigy CRM support got when it was made by hand or could not be made. A failed or refused
 * change can be tried again (a new preview, then confirm); a pipeline transfer shows its progress and can be
 * resumed or cancelled. Leaders only. Ids, SLM names and dates only: never a patient detail.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api || !api.crmChanges) return;
  const { h } = ui;
  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "c-" + Date.now() + "-" + Math.random().toString(36).slice(2);

  const TYPES = {
    reassign_lead: "Reassign lead",
    set_follow_up: "Set follow-up date",
    add_note: "Add note or outcome",
    create_call_task: "Create call task",
    transfer_pipeline: "Pipeline transfer",
  };
  const ROUTES = {
    api: "API",
    robot: "Robot",
    manual: "By hand",
    off: "Switched off",
  };
  /** status → [label, tone]; a manual change waiting is with support, not with the API. */
  function statusOf(status, route) {
    if (status === "pending_read_back")
      return route === "manual"
        ? ["With CRM support (by hand)", "amber"]
        : ["Waiting for read back", "amber"];
    return (
      {
        done: ["Done", "green"],
        mismatch: ["Not shown on read back", "red"],
        failed: ["Not made", "red"],
        refused: ["Refused", "grey"],
        in_progress: ["In progress", "blue"],
      }[status] || [status, "neutral"]
    );
  }
  const STATUS_FILTER = [
    ["done", "Done"],
    ["pending_read_back", "Waiting (read back or by hand)"],
    ["mismatch", "Not shown on read back"],
    ["failed", "Not made"],
    ["refused", "Refused"],
    ["in_progress", "In progress"],
  ];
  const RUN_STATUS = {
    running: ["Running", "blue"],
    paused: ["Paused", "amber"],
    done: ["Done", "green"],
    manual: ["With CRM support (by hand)", "amber"],
    cancelled: ["Cancelled", "grey"],
  };
  const MAIL = {
    sent: "Emailed to Prodigy CRM support.",
    held: "Not emailed yet: Action MCP email is switched off (notify.email_enabled).",
    no_recipients:
      "Not emailed: no support address is set (crm.support_emails), so the ticket is only stored and logged.",
    failed: "The email to support failed; the ticket is stored.",
  };
  const WHY = {
    manual: "This change type is made by hand.",
    mismatch: "The change was made but the CRM did not show it on read back.",
    routes_failed: "Neither the API nor the robot could make the change.",
  };
  const chip = (text, tone) =>
    h("span", { class: "ws-chip ws-tone-" + (tone || "neutral") }, text);
  const statusChip = (s, route) => {
    const [label, tone] = statusOf(s, route);
    return h(
      "span",
      { class: "ws-chip ws-status ws-tone-" + tone },
      tone === "green"
        ? ui.icon("check")
        : tone === "red"
          ? ui.icon("alert")
          : null,
      label,
    );
  };
  const whoName = (names, id) =>
    String(id || "").startsWith("system:")
      ? "Automatic (" + String(id).slice(7).replace(/_/g, " ") + ")"
      : names[id] || id || "Unknown";
  /** A table in a keyboard-reachable scroll box, so it scrolls on a phone. */
  const scroll = (label, table) =>
    h(
      "div",
      {
        class: "ws-jscroll",
        tabindex: "0",
        role: "region",
        aria: { label },
      },
      table,
    );
  function section(title, help, ...content) {
    const id = "ws-c-" + title.toLowerCase().replace(/\W+/g, "-");
    return h(
      "section",
      { class: "ws-sec", aria: { labelledby: id } },
      h(
        "div",
        { class: "ws-sec-head" },
        h("h2", { id }, title),
        help ? h("p", { class: "ws-sec-help" }, help) : null,
      ),
      ...content,
    );
  }
  const refusalText = (r) =>
    r?.message ||
    (r?.error ? "The server refused it (" + r.error + ")." : "Not available.");

  async function namesOf() {
    const names = {};
    try {
      for (const p of await api.people()) names[p.userId] = p.name;
    } catch {
      /* names are a nicety: ids stand in */
    }
    return names;
  }

  // ---------------------------------------------------------------- the list

  async function renderList(ctx) {
    const q = ctx.query;
    const filter = {
      unit: q.get("unit") || "",
      type: q.get("type") || "",
      route: q.get("route") || "",
      status: q.get("status") || "",
    };
    const [list, transfers, names] = await Promise.all([
      api.crmChanges(filter),
      api.crmTransfers(filter.unit || null),
      namesOf(),
    ]);
    if (!ctx.live()) return;
    if (!list.ok) {
      ctx.paint(
        ui.emptyState({
          title: "Changes are not available.",
          detail: refusalText(list),
        }),
      );
      return;
    }
    const setFilter = (k, v) => {
      const next = new URLSearchParams();
      for (const [key, val] of Object.entries({ ...filter, [k]: v }))
        if (val) next.set(key, val);
      ctx.go("changes", null, next.toString());
    };
    const pick = (label, key, options) => {
      const sel = ui.select([["", "All"], ...options], filter[key]);
      sel.addEventListener("change", () => setFilter(key, sel.value));
      return ui.field(label, sel);
    };
    const toolbar = h(
      "div",
      { class: "ws-toolbar" },
      h(
        "div",
        { class: "ws-toolbar-row ws-filters" },
        pick(
          "Unit",
          "unit",
          list.units.map((u) => [u.key, u.label]),
        ),
        pick("Type", "type", Object.entries(TYPES)),
        pick("Route", "route", Object.entries(ROUTES)),
        pick("Status", "status", STATUS_FILTER),
        Object.values(filter).some(Boolean)
          ? ui.button("Clear filters", () => ctx.go("changes"), {
              small: true,
            })
          : null,
      ),
    );
    const count = (s) => list.byStatus?.[s] || 0;
    const tiles = h(
      "div",
      { class: "ws-tiles", role: "list", aria: { label: "Changes by status" } },
      [
        ["done", "Done"],
        ["pending_read_back", "Waiting"],
        ["failed", "Not made"],
        ["mismatch", "Not shown on read back"],
        ["refused", "Refused"],
      ].map(([s, label]) =>
        h(
          "button",
          {
            type: "button",
            role: "listitem",
            class: "ws-tile" + (count(s) ? " has-items" : ""),
            aria: {
              label: count(s) + " " + label + ". Show only these.",
              pressed: String(filter.status === s),
            },
            onclick: () => setFilter("status", filter.status === s ? "" : s),
          },
          h("span", { class: "ws-tile-n" }, String(count(s))),
          h("span", { class: "ws-tile-t" }, label),
        ),
      ),
    );
    const rows = list.changes;
    const table = rows.length
      ? scroll(
          "CRM changes",
          h(
            "table",
            { class: "ws-table ws-jtable" },
            h(
              "caption",
              { class: "ws-caption" },
              rows.length +
                " of " +
                list.total +
                " change" +
                (list.total === 1 ? "" : "s") +
                ", newest first",
            ),
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                [
                  "Asked",
                  "Unit",
                  "Change",
                  "CRM lead",
                  "Route",
                  "Status",
                  "Ticket",
                ].map((t) => h("th", { scope: "col" }, t)),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((c) =>
                h(
                  "tr",
                  null,
                  h(
                    "td",
                    null,
                    ui.fmtTime(c.requestedAt, ctx.today),
                    h(
                      "div",
                      { class: "ws-sub" },
                      whoName(names, c.requestedBy),
                    ),
                  ),
                  h("td", null, c.unit),
                  h(
                    "th",
                    { scope: "row" },
                    ui.link(
                      TYPES[c.type] || c.type,
                      "#ws/changes/" + encodeURIComponent(c.changeId),
                      "ws-row-link",
                    ),
                    c.runId
                      ? h("div", { class: "ws-sub" }, "Part of " + c.runId)
                      : null,
                  ),
                  h("td", null, c.crmLeadId || "—"),
                  h("td", null, c.route ? ROUTES[c.route] || c.route : "—"),
                  h("td", null, statusChip(c.status, c.route)),
                  h("td", null, c.ticketId || "—"),
                ),
              ),
            ),
          ),
        )
      : ui.emptyState({
          title: list.total
            ? "No change matches these filters."
            : "No CRM changes yet.",
          detail: list.total
            ? "Clear a filter to see more."
            : "Changes asked through Claude (crm_change), the digest's reassign, journeys and SLM replies appear here, with how each was made.",
          action: list.total
            ? ui.button("Clear filters", () => ctx.go("changes"))
            : null,
        });
    ctx.paint(
      h(
        "p",
        { class: "ws-lede" },
        "CRM change requests in your units: who asked, how each was made (API, robot or by hand), and whether the CRM shows it. Nothing here changes the CRM without a preview and your confirmation.",
      ),
      toolbar,
      tiles,
      section(
        "Change requests",
        "Open a change to see its attempts, its ticket, and whether it can be tried again.",
        table,
      ),
      transferSection(ctx, transfers, names),
    );
  }

  // ---------------------------------------------------------------- transfers

  function transferSection(ctx, t, names) {
    if (!t?.ok)
      return section("Pipeline transfers", null, ui.unknown(refusalText(t)));
    const body = t.transfers.length
      ? h(
          "ul",
          { class: "ws-rows" },
          t.transfers.map((r) => transferRow(ctx, r, names)),
        )
      : ui.emptyState({
          title: "No pipeline transfers.",
          detail:
            "A Unit Head moves a departed SLM's open leads through Claude (crm_transfer); its progress shows here.",
        });
    return section(
      "Pipeline transfers",
      "Leads move in batches inside the allowed hours. A failure pauses the run; resume tries only the leads not moved.",
      body,
    );
  }

  function transferRow(ctx, r, names) {
    const [label, tone] = RUN_STATUS[r.status] || [r.status, "neutral"];
    const actions = [];
    if (r.canResume)
      actions.push(
        ui.button(
          "Resume",
          async () => {
            const out = await api.resumeTransfer(r.runId);
            if (!out.ok) return ui.toast(refusalText(out), "red");
            ui.toast("Transfer resumed.", "green");
            ctx.refresh();
          },
          { small: true, primary: true },
        ),
      );
    if (r.canCancel)
      actions.push(
        ui.button("Cancel transfer", () => cancelTransfer(ctx, r), {
          small: true,
          danger: true,
        }),
      );
    return h(
      "li",
      { class: "ws-row" },
      h(
        "div",
        { class: "ws-row-main" },
        h(
          "p",
          { class: "ws-row-title" },
          r.fromSlm + " → " + r.toSlm,
          " ",
          chip(label, tone),
        ),
        h(
          "p",
          { class: "ws-row-meta" },
          r.unit +
            " · " +
            r.moved.length +
            " of " +
            r.total +
            " moved · " +
            r.batches +
            " batch" +
            (r.batches === 1 ? "" : "es") +
            " · confirmed by " +
            whoName(names, r.confirmedBy) +
            " " +
            ui.fmtTime(r.confirmedAt, ctx.today) +
            (r.ticketId ? " · ticket " + r.ticketId : ""),
        ),
        r.pausedReason ? h("p", { class: "ws-hint" }, r.pausedReason) : null,
        r.waiting ? h("p", { class: "ws-hint" }, r.waiting) : null,
        r.unmoved.length
          ? h(
              "details",
              { class: "ws-history" },
              h("summary", null, r.unmoved.length + " not moved"),
              h("p", { class: "ws-sub" }, r.unmoved.join(", ")),
            )
          : null,
      ),
      actions.length ? h("div", { class: "ws-row-actions" }, actions) : null,
    );
  }

  async function cancelTransfer(ctx, r) {
    const out = await api.previewTransferCancel(r.runId);
    if (!out.ok) return ui.toast(refusalText(out), "red");
    const p = out.preview;
    const key = newKey();
    const done = await ui.confirmPreview({
      title: "Cancel the transfer " + r.fromSlm + " → " + r.toSlm + "?",
      preview: p,
      body: h(
        "dl",
        { class: "ws-dl" },
        h("dt", null, "Now"),
        h("dd", null, (RUN_STATUS[p.current.status] || [p.current.status])[0]),
        h("dt", null, "Moved"),
        h("dd", null, String(p.current.moved)),
        h("dt", null, "Not moved"),
        h("dd", null, String(p.current.unmoved)),
      ),
      confirmLabel: "Cancel transfer",
      onConfirm: () => api.confirm({ token: p.token, idempotencyKey: key }),
    });
    if (done?.ok) {
      ui.toast("Transfer cancelled.", "green");
      ctx.refresh();
    }
  }

  // ---------------------------------------------------------------- one change

  async function renderOne(ctx) {
    const [r, names] = await Promise.all([api.crmChange(ctx.id), namesOf()]);
    if (!ctx.live()) return;
    const back = ui.link("← All changes", "#ws/changes", "ws-link");
    if (!r.ok) {
      ctx.paint(
        back,
        ui.emptyState({
          title: "This change is not available.",
          detail: refusalText(r),
          action: ui.link("All changes", "#ws/changes", "ws-btn"),
        }),
      );
      return;
    }
    const c = r.change;
    ctx.setTitle((TYPES[c.type] || c.type) + " · " + c.changeId);
    const keys = [
      ...new Set([
        ...Object.keys(c.current || {}),
        ...Object.keys(c.proposed || {}),
      ]),
    ];
    const values = keys.length
      ? scroll(
          "Values",
          h(
            "table",
            { class: "ws-table ws-compare" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", { scope: "col" }, ""),
                h("th", { scope: "col" }, "Before"),
                h("th", { scope: "col" }, "Asked for"),
              ),
            ),
            h(
              "tbody",
              null,
              keys.map((k) =>
                h(
                  "tr",
                  {
                    class:
                      String(c.current?.[k] ?? "") !==
                      String(c.proposed?.[k] ?? "")
                        ? "is-changed"
                        : null,
                  },
                  h("th", { scope: "row" }, k),
                  h("td", null, c.current?.[k] ?? "—"),
                  h("td", null, c.proposed?.[k] ?? "—"),
                ),
              ),
            ),
          ),
        )
      : null;
    const attempts = c.attempts?.length
      ? h(
          "ol",
          { class: "ws-versions" },
          c.attempts.map((a) =>
            h(
              "li",
              null,
              h(
                "b",
                null,
                (ROUTES[a.route] || a.route) +
                  ": " +
                  a.outcome.replace(/_/g, " "),
              ),
              h(
                "span",
                { class: "ws-sub" },
                " · " + ui.fmtTime(a.at, ctx.today),
              ),
              a.detail ? h("p", { class: "ws-hint" }, a.detail) : null,
            ),
          ),
        )
      : h(
          "p",
          { class: "ws-hint" },
          c.route === "manual"
            ? "No automatic attempt: this change type is made by hand from its ticket."
            : "No attempt was made.",
        );
    const ticket = r.ticket
      ? h(
          "dl",
          { class: "ws-dl" },
          h("dt", null, "Ticket"),
          h("dd", null, r.ticket.ticketId),
          h("dt", null, "Why"),
          h("dd", null, WHY[r.ticket.why] || r.ticket.why),
          h("dt", null, "Raised"),
          h("dd", null, ui.fmtTime(r.ticket.at, ctx.today)),
          h("dt", null, "Email"),
          h(
            "dd",
            { class: r.ticket.mail === "sent" ? null : "ws-warn-text" },
            MAIL[r.ticket.mail] || r.ticket.mail,
          ),
        )
      : h(
          "p",
          { class: "ws-hint" },
          "No ticket: the change did not need a person.",
        );
    const retry = r.retry.allowed
      ? h(
          "div",
          null,
          h("p", { class: "ws-hint" }, r.retry.reason),
          ui.button("Try again", () => retryChange(ctx, c), { primary: true }),
        )
      : h("p", { class: "ws-hint" }, r.retry.reason);
    ctx.paint(
      back,
      h(
        "section",
        { class: "ws-card", aria: { label: "The change" } },
        h(
          "div",
          { class: "ws-card-row" },
          h("h2", { class: "ws-card-h" }, TYPES[c.type] || c.type),
          statusChip(c.status, c.route),
        ),
        h(
          "dl",
          { class: "ws-dl" },
          h("dt", null, "Unit"),
          h("dd", null, c.unit),
          h("dt", null, "CRM lead"),
          h("dd", null, c.crmLeadId || "—"),
          h("dt", null, "Asked by"),
          h("dd", null, whoName(names, c.requestedBy)),
          h("dt", null, "Asked"),
          h("dd", null, ui.fmtTime(c.requestedAt, ctx.today)),
          h("dt", null, "Route"),
          h("dd", null, c.route ? ROUTES[c.route] || c.route : "—"),
          c.finishedAt ? h("dt", null, "Finished") : null,
          c.finishedAt
            ? h("dd", null, ui.fmtTime(c.finishedAt, ctx.today))
            : null,
          c.runId ? h("dt", null, "Transfer") : null,
          c.runId ? h("dd", null, c.runId) : null,
        ),
        c.reason ? h("p", { class: "ws-hint" }, c.reason) : null,
      ),
      section(
        "Values",
        "What the CRM showed before, and what was asked for.",
        values || ui.unknown("no values recorded"),
      ),
      section(
        "Attempts",
        "Each route tried, in order, and what it answered.",
        attempts,
      ),
      section("Ticket", "What Prodigy CRM support was asked to do.", ticket),
      section("Try again", null, retry),
    );
  }

  async function retryChange(ctx, c) {
    const out = await api.previewCrmRetry(c.changeId);
    if (!out.ok) return ui.toast(refusalText(out), "red");
    const p = out.preview;
    const key = newKey();
    const keys = [
      ...new Set([
        ...Object.keys(p.current || {}),
        ...Object.keys(p.proposed || {}),
      ]),
    ];
    const done = await ui.confirmPreview({
      title: "Try " + (TYPES[c.type] || c.type).toLowerCase() + " again?",
      preview: { ...p, warnings: out.warnings },
      body: h(
        "table",
        { class: "ws-table ws-compare" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("th", { scope: "col" }, ""),
            h("th", { scope: "col" }, "Now"),
            h("th", { scope: "col" }, "After"),
          ),
        ),
        h(
          "tbody",
          null,
          keys.map((k) =>
            h(
              "tr",
              { class: "is-changed" },
              h("th", { scope: "row" }, k),
              h("td", null, p.current?.[k] ?? "—"),
              h("td", null, p.proposed?.[k] ?? "—"),
            ),
          ),
          h(
            "tr",
            null,
            h("th", { scope: "row" }, "Route"),
            h("td", { colspan: "2" }, ROUTES[p.route] || p.route),
          ),
        ),
      ),
      confirmLabel: "Make the change",
      onConfirm: () => api.confirm({ token: p.token, idempotencyKey: key }),
    });
    if (done?.ok) {
      const id = done.result?.changeId;
      ui.toast(
        "Change sent: " +
          statusOf(done.result?.status, done.result?.route)[0] +
          ".",
        "green",
      );
      if (id) ctx.go("changes", id);
      else ctx.refresh();
    }
  }

  ws.register("changes", {
    title: (r) => (r.id ? "Change" : "Changes"),
    allow: (me) => !!me.isLeader,
    render: (ctx) => (ctx.id ? renderOne(ctx) : renderList(ctx)),
  });
})();
