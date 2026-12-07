/* global window, document, crypto */
/*
 * Review pack (lane am-workspace, Flow 1.6, US-1.20). Last week's actions and where each
 * stands, then per unit: bottleneck, cause and proposals. A presentation mode for the Tuesday
 * meeting records a commitment as an action inline. A unit with an incomplete feed reads
 * "Not available" with the reason; it is never estimated.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const C = api.constants;
  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "k-" + Date.now() + "-" + Math.random().toString(36).slice(2);

  function resultCell(a) {
    const m = a.metric;
    if (!m)
      return a.status === "closed"
        ? h("span", null, "Confirmed by the raiser")
        : h("span", { class: "ws-sub" }, "Raiser confirms");
    const unit = C.MEASURES[m.measure]?.unit || "";
    if (m.measured == null)
      return ui.unknown(
        a.status === "awaiting_data"
          ? "90-day window not mature"
          : a.checkDate
            ? "checked " + ui.fmtDay(a.checkDate)
            : "no check date",
      );
    return h(
      "span",
      null,
      h("b", null, m.measured + unit),
      h(
        "span",
        { class: "ws-sub" },
        " vs target " + m.target + unit + " (from " + m.baseline + unit + ")",
      ),
    );
  }

  function lastWeekTable(pack, ctx, compact) {
    if (!pack.lastWeek.length)
      return ui.emptyState({ title: "No actions moved last week." });
    return h(
      "table",
      {
        class:
          "ws-table ws-stack no-sort" + (compact ? " ws-table-compact" : ""),
      },
      h(
        "caption",
        { class: "ws-caption" },
        "Raised, accepted, done, verified, slipped and escalated, by unit",
      ),
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          ["Action", "Unit", "Owner", "Status", "Due", "Result"].map((c) =>
            h("th", { scope: "col" }, c),
          ),
        ),
      ),
      h(
        "tbody",
        null,
        pack.lastWeek.map((a) => {
          const done = ["closed", "landed"].includes(a.status);
          return h(
            "tr",
            null,
            h(
              "th",
              { scope: "row", data: { label: "Action" } },
              ui.link(a.title, "#ws/action/" + a.actionId),
            ),
            h(
              "td",
              { data: { label: "Unit" } },
              ctx.units[a.unitKey] || a.unitKey,
            ),
            h(
              "td",
              { data: { label: "Owner" } },
              pack.names[a.ownerId] || "Unknown",
            ),
            h("td", { data: { label: "Status" } }, ui.statusChip(a.status)),
            h(
              "td",
              { data: { label: "Due" } },
              ui.dateChip("due", a.dueDate, pack.today, done),
            ),
            h("td", { data: { label: "Result" } }, resultCell(a)),
          );
        }),
      ),
    );
  }

  /** Inline "record commitment as action": what, owner, due → preview → confirm. */
  function commitmentForm(u, ctx, names) {
    const wrap = h("div", { class: "ws-commit" });
    const open = ui.button("Record commitment as action", () => draw(true), {
      small: true,
    });
    function draw(on) {
      if (!on) {
        wrap.replaceChildren(open);
        return;
      }
      const what = h("input", {
        type: "text",
        class: "ws-input",
        maxlength: "200",
        placeholder: "e.g. Dr. S. Narayan's case review by Friday",
      });
      const owner = h(
        "select",
        { class: "ws-input" },
        h("option", { value: "" }, "Loading…"),
      );
      const due = h("input", {
        type: "date",
        class: "ws-input",
        min: ctx.today,
        value: api.addDays(ctx.today, 7),
      });
      const fWhat = ui.field("What was committed", what);
      const fOwner = ui.field("Owner", owner);
      const fDue = ui.field("Due", due);
      const msg = h("p", { class: "ws-field-err", role: "alert" });
      void api.people(u.unitKey).then((list) => {
        owner.replaceChildren(
          h("option", { value: "" }, "Choose…"),
          ...list.map((p) =>
            h(
              "option",
              { value: p.userId },
              p.name + " · " + (ui.ROLES[p.role] || p.role),
            ),
          ),
        );
      });
      const form = h(
        "form",
        {
          class: "ws-commit-form",
          novalidate: true,
          aria: { label: "Record a commitment for " + u.label },
          onsubmit: async (e) => {
            e.preventDefault();
            msg.textContent = "";
            for (const x of [fWhat, fOwner, fDue]) x.setError("");
            const r = await api.previewRaise({
              title: what.value,
              expectedResult: what.value,
              type: "review",
              unitKey: u.unitKey,
              ownerId: owner.value,
              target: { kind: "unit", key: u.unitKey, label: u.label },
              verification: "raiser",
              dueDate: due.value,
            });
            if (!r.ok) {
              fWhat.setError(r.errors?.title || r.errors?.expectedResult);
              fOwner.setError(r.errors?.ownerId);
              fDue.setError(r.errors?.dueDate);
              msg.textContent = r.message;
              return;
            }
            const key = newKey();
            const saved = await ui.confirmPreview({
              title: "Record this commitment?",
              preview: r.preview,
              body: ws.actionCard(r.preview.proposed, names, ctx.units),
              confirmLabel: "Record action",
              onConfirm: () =>
                api.confirm({ token: r.preview.token, idempotencyKey: key }),
            });
            if (saved?.ok) {
              ui.toast(
                "Recorded " +
                  saved.result.actionId +
                  " for " +
                  (names[saved.result.ownerId] || "the owner") +
                  ".",
                "green",
              );
              draw(false);
            }
          },
        },
        h("div", { class: "ws-form-grid" }, fWhat, fOwner, fDue),
        msg,
        h(
          "div",
          { class: "ws-form-foot" },
          ui.button("Cancel", () => draw(false), { small: true }),
          h(
            "button",
            { type: "submit", class: "ws-btn ws-btn-primary ws-btn-sm" },
            "Preview",
          ),
        ),
      );
      wrap.replaceChildren(form);
      what.focus();
    }
    draw(false);
    return wrap;
  }

  function unitCard(u, ctx, pack, reload, inSlide) {
    const headId = "ws-rv-" + u.unitKey;
    const names = pack.names;
    if (!u.available)
      return h(
        "section",
        { class: "ws-card ws-unit-card is-na", aria: { labelledby: headId } },
        h(
          "h3",
          { class: "ws-card-h" + (inSlide ? " ws-sr" : ""), id: headId },
          u.label,
        ),
        ui.unknown(
          (u.day ? "data for " + ui.fmtDay(u.day) + ": " : "") + u.reason + ".",
        ),
        commitmentForm(u, ctx, names),
      );
    const b = u.bottleneck;
    const unit = C.MEASURES[b.measure]?.unit || "";
    const gap = Math.round((b.value - b.target) * 10) / 10;
    return h(
      "section",
      { class: "ws-card ws-unit-card", aria: { labelledby: headId } },
      h(
        "h3",
        { class: "ws-card-h" + (inSlide ? " ws-sr" : ""), id: headId },
        u.label,
      ),
      h(
        "div",
        { class: "ws-bottleneck" },
        h("p", { class: "ws-label" }, "Bottleneck"),
        h(
          "p",
          { class: "ws-big" },
          h(
            "button",
            {
              type: "button",
              class: "ws-num",
              title: "Open in Command Center",
              onclick: () =>
                ctx.openView(C.MEASURES[b.measure]?.view || "command"),
            },
            b.value + unit,
          ),
          h(
            "span",
            { class: "ws-sub" },
            " " +
              b.label +
              " · target " +
              b.target +
              unit +
              " · last week " +
              b.previous +
              unit,
          ),
        ),
        h(
          "p",
          { class: gap < 0 ? "ws-bad" : "ws-good" },
          gap < 0
            ? Math.abs(gap) +
                (unit === "%" ? " points" : unit) +
                " below target"
            : "On or above target",
        ),
      ),
      h("h4", { class: "ws-label" }, "Cause"),
      h(
        "ul",
        { class: "ws-causes" },
        u.causes.map((c) =>
          h("li", null, h("b", null, c.label + ": "), c.text),
        ),
      ),
      h("h4", { class: "ws-label" }, "Proposals (" + u.proposals.length + ")"),
      u.proposals.length
        ? h(
            "ul",
            { class: "ws-rows" },
            u.proposals.map((a) => {
              let row;
              row = ui.listRow(a, {
                names,
                units: ctx.units,
                today: pack.today,
                showOwner: true,
                buttons: ws.ops.buttonsFor(a, {
                  order: ["accept", "reject"],
                  small: true,
                  el: () => row,
                  onSaved: reload,
                }),
              });
              return row;
            }),
          )
        : h("p", { class: "ws-none" }, "No open proposals."),
      commitmentForm(u, ctx, names),
    );
  }

  function present(pack, ctx, reload) {
    const slides = [
      {
        title: "Tuesday review",
        body: () => {
          const counts = {};
          for (const a of pack.lastWeek)
            counts[a.status] = (counts[a.status] || 0) + 1;
          return h(
            "div",
            { class: "ws-slide-cover" },
            h(
              "p",
              { class: "ws-lede" },
              "Week of " +
                ui.fmtDay(pack.weekFrom) +
                " – " +
                ui.fmtDay(pack.weekTo),
            ),
            h(
              "div",
              { class: "ws-tiles" },
              Object.entries(counts).map(([s, n]) =>
                h(
                  "div",
                  { class: "ws-tile" },
                  h("span", { class: "ws-tile-n" }, String(n)),
                  h("span", { class: "ws-tile-t" }, ui.STATUS[s]?.[0] || s),
                ),
              ),
            ),
          );
        },
      },
      {
        title: "Last week's actions",
        body: () => lastWeekTable(pack, ctx, true),
      },
      ...pack.units.map((u) => ({
        title: u.label,
        body: () => unitCard(u, ctx, pack, reload, true),
      })),
    ];
    let i = 0;
    const stage = h("div", { class: "ws-slide", tabindex: "-1" });
    const counter = h("span", { class: "ws-sub", aria: { live: "polite" } });
    const prev = ui.button("← Previous", () => show(i - 1));
    const next = ui.button("Next →", () => show(i + 1), { primary: true });
    const dlg = h(
      "dialog",
      { class: "ws-present", aria: { label: "Review pack presentation" } },
      h(
        "div",
        { class: "ws-present-bar" },
        h("b", null, "Review pack"),
        counter,
        h("span", { class: "ws-grow" }),
        prev,
        next,
        ui.button("Exit (Esc)", () => close()),
      ),
      stage,
    );
    function show(n) {
      i = Math.max(0, Math.min(slides.length - 1, n));
      const s = slides[i];
      stage.replaceChildren(
        h("h2", { class: "ws-slide-h" }, s.title),
        s.body(),
      );
      counter.textContent = "Slide " + (i + 1) + " of " + slides.length;
      prev.disabled = i === 0;
      next.disabled = i === slides.length - 1;
      stage.focus();
    }
    function close() {
      dlg.close();
      dlg.remove();
      reload();
    }
    dlg.addEventListener("keydown", (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        show(i + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        show(i - 1);
      }
    });
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    document.body.append(dlg);
    dlg.showModal();
    show(0);
    return dlg;
  }

  async function render(ctx) {
    let pack;
    async function load() {
      pack = await api.reviewPack();
      if (!ctx.live()) return;
      ctx.paint(
        h(
          "div",
          { class: "ws-pack-head" },
          h(
            "p",
            { class: "ws-lede" },
            "For the review on " +
              ui.fmtLong(pack.meetingOn) +
              " · week of " +
              ui.fmtDay(pack.weekFrom) +
              " – " +
              ui.fmtDay(pack.weekTo) +
              " · pack ready " +
              ui.fmtTime(pack.generatedAt, pack.today),
          ),
          ui.button("Presentation mode", () => present(pack, ctx, load), {
            primary: true,
          }),
        ),
        h(
          "section",
          { class: "ws-sec", aria: { labelledby: "ws-rv-last" } },
          h(
            "div",
            { class: "ws-sec-head" },
            h(
              "h2",
              { id: "ws-rv-last" },
              "1. Last week's actions",
              h("span", { class: "ws-count" }, String(pack.lastWeek.length)),
            ),
          ),
          lastWeekTable(pack, ctx),
        ),
        h(
          "section",
          { class: "ws-sec", aria: { labelledby: "ws-rv-units" } },
          h(
            "div",
            { class: "ws-sec-head" },
            h(
              "h2",
              { id: "ws-rv-units" },
              "2. By unit: bottleneck, cause, proposals",
            ),
          ),
          h(
            "div",
            { class: "ws-unit-grid" },
            pack.units.map((u) => unitCard(u, ctx, pack, load)),
          ),
        ),
      );
    }
    ws.pages.review.presentNow = () => pack && present(pack, ctx, load);
    await load();
  }

  ws.register("review", {
    title: "Review pack",
    allow: (me) => me.isLeader || me.role === "analyst",
    render,
  });
})();
