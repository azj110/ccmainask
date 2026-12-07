/* global window */
/*
 * Action page (lane am-workspace, US-1.23 link target, principles 3, 4, 7 and 11).
 * The one page every email and WhatsApp link opens: header, evidence, children, one thread,
 * and only the operations this person may do. Works at 375 px with the actions at the bottom.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  async function render(ctx) {
    let data;
    const save = h("span", { class: "ws-save" });

    async function load() {
      data = await api.getAction(ctx.id);
      if (!ctx.live()) return;
      if (!data.ok) {
        ctx.setTitle("Action not available");
        ctx.paint(
          ui.emptyState({
            title: "This action isn't available to you.",
            detail:
              "It may have been removed, or it belongs to a unit outside your scope. If someone sent you this link, ask them to check the owner.",
            action: ui.link("Go to My day", "#ws/day", "ws-btn ws-btn-primary"),
          }),
        );
        return;
      }
      paint();
    }
    function paint() {
      const a = data.action;
      const n = data.names;
      ctx.setTitle(a.title);
      ui.saveState(save, "version", { version: a.version });
      const done = ["closed", "landed", "rejected"].includes(a.status);
      const crumbs = data.parents.length
        ? h(
            "nav",
            { class: "ws-crumbs", aria: { label: "Parent actions" } },
            h(
              "ol",
              null,
              data.parents.map((p) =>
                h(
                  "li",
                  null,
                  p.visible
                    ? ui.link(p.title, "#ws/action/" + p.actionId)
                    : h("span", { class: "ws-sub" }, p.title),
                ),
              ),
            ),
          )
        : null;
      let header;
      const buttons = ws.ops.buttonsFor(a, {
        el: () => header,
        onSaved: (r) => (r?.ok ? afterSave() : null),
      });
      const blockedNote =
        a.blocked?.claim_done && a.allowed.includes("claim_done")
          ? h("p", { class: "ws-hint" }, "Claim done: " + a.blocked.claim_done)
          : null;
      const bar = buttons.length
        ? h(
            "div",
            {
              class: "ws-actionbar",
              role: "group",
              aria: { label: "What you can do" },
            },
            buttons,
            blockedNote,
          )
        : h(
            "p",
            { class: "ws-hint ws-actionbar-none" },
            done
              ? "This action is " +
                  (ui.STATUS[a.status]?.[0] || a.status).toLowerCase() +
                  ". Nothing left to do."
              : "Nothing for you to do on this one right now. You'll be told if that changes.",
          );
      const owner = data.names[a.ownerId];
      header = h(
        "header",
        { class: "ws-card ws-action-head" },
        crumbs,
        h(
          "div",
          { class: "ws-head-top" },
          ui.typeTag(a.type),
          h("span", { class: "ws-meta" }, a.actionId),
          h("span", { class: "ws-meta" }, ctx.units[a.unitKey] || a.unitKey),
          save,
        ),
        h(
          "div",
          { class: "ws-chips" },
          ui.statusChip(a.status),
          ui.verificationChip(a),
          ui.dateChip("due", a.dueDate, data.today, done),
          a.checkDate ? ui.dateChip("check", a.checkDate, data.today) : null,
          a.slips
            ? h(
                "span",
                { class: "ws-chip ws-tone-red" },
                a.slips === 1
                  ? "Slipped once"
                  : "Slipped " + a.slips + " times",
              )
            : null,
        ),
        h(
          "dl",
          { class: "ws-facts" },
          h(
            "div",
            null,
            h("dt", null, "Owner"),
            h("dd", null, ui.personTag(owner || "Unknown")),
          ),
          h(
            "div",
            null,
            h("dt", null, "Raised by"),
            h("dd", null, n[a.raisedBy] || "Unknown"),
          ),
          h("div", null, h("dt", null, "About"), h("dd", null, a.target.label)),
          h(
            "div",
            null,
            h("dt", null, "Due"),
            h("dd", null, ui.fmtLong(a.dueDate)),
          ),
          a.checkDate
            ? h(
                "div",
                null,
                h("dt", null, "Check"),
                h("dd", null, ui.fmtLong(a.checkDate)),
              )
            : null,
        ),
        bar,
      );
      const expected = h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-exp-h" } },
        h("h2", { class: "ws-card-h", id: "ws-exp-h" }, "What done looks like"),
        h("p", { class: "ws-prose" }, a.expectedResult),
      );
      const evidence = ui.evidencePanel(a, {
        measures: api.constants.MEASURES,
        dataDay: data.dataDay,
        unitLabel: ctx.units[a.unitKey],
        openView: ctx.openView,
      });
      const roll = ui.rollup(data.children);
      const children = h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-kids-h" } },
        h(
          "div",
          { class: "ws-card-row" },
          h(
            "h2",
            { class: "ws-card-h", id: "ws-kids-h" },
            "Child actions",
            roll ? h("span", { class: "ws-rollup" }, roll) : null,
          ),
          a.allowed.includes("add_child")
            ? ui.link(
                "Add child action",
                "#ws/raise?parent=" + encodeURIComponent(a.actionId),
                "ws-btn ws-btn-sm",
              )
            : null,
        ),
        data.children.length
          ? h(
              "ul",
              { class: "ws-rows" },
              data.children.map((c) =>
                ui.listRow(c, {
                  names: n,
                  units: ctx.units,
                  today: data.today,
                }),
              ),
            )
          : h(
              "p",
              { class: "ws-none" },
              a.allowed.includes("add_child")
                ? "None yet. Break it down for your people with Add child action."
                : "None.",
            ),
      );
      const thread = h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-thread-h" } },
        h(
          "h2",
          { class: "ws-card-h", id: "ws-thread-h" },
          "Thread",
          h(
            "span",
            { class: "ws-sub" },
            " · website, WhatsApp, email and Claude in one place",
          ),
        ),
        ui.thread(data.thread, {
          names: n,
          today: data.today,
          mentionable: data.mentionable,
          measures: api.constants.MEASURES,
          reasons: [
            ...api.constants.REJECT_REASONS,
            ...api.constants.CLAIM_REJECT_REASONS,
          ],
        }),
        a.allowed.includes("comment")
          ? ui.composer({
              mentionable: data.mentionable,
              onSubmit: async (text, mentions) => {
                ui.saveState(save, "saving");
                const r = await api.comment(a.actionId, text, mentions);
                if (!r.ok) {
                  ui.saveState(save, "error", r);
                  return false;
                }
                await afterSave();
                return true;
              },
            })
          : null,
      );
      ctx.paint(
        header,
        h(
          "div",
          { class: "ws-action" },
          h("div", { class: "ws-action-main" }, expected, children, thread),
          h(
            "aside",
            { class: "ws-action-side", aria: { label: "Evidence" } },
            evidence,
          ),
        ),
      );
    }
    async function afterSave() {
      const y = window.scrollY;
      await load();
      window.scrollTo?.(0, y);
      ui.saveState(save, "saved");
    }
    ws.pages.action.onChanges = (changed) => {
      if (!ctx.live() || !data?.ok) return;
      const mine = changed.find((c) => c.actionId === data.action.actionId);
      if (
        !mine ||
        (mine.version <= data.action.version &&
          mine.updatedBy === ctx.me.userId)
      )
        return;
      if (mine.updatedBy === ctx.me.userId) return void afterSave();
      const who = data.names[mine.updatedBy] || "someone else";
      ui.saveState(save, "changed", {
        message: "Changed by " + who + " just now.",
        onReload: () => afterSave(),
      });
    };
    await load();
  }

  ws.register("action", { title: "Action", render });
})();
