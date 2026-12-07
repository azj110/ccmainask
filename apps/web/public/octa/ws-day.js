/* global window, document */
/*
 * My day — the workspace home (lane am-workspace, principle 1): what needs me first.
 * Proposals waiting for my answer, actions due or overdue, claims I must confirm, escalations,
 * then everything else. One line per item, one primary button, bulk accept for proposals.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  if (!ws || !ui) return;
  const { h } = ui;

  const SECTIONS = [
    [
      "proposals",
      "Waiting for your answer",
      "Proposals from the data or from a leader. Accept, edit or reject; a rejection needs a reason.",
      ["accept", "reject", "edit"],
    ],
    [
      "due",
      "Due or overdue",
      "Your actions due in the next 3 days. Overdue first.",
      ["claim_done", "start", "reopen"],
    ],
    [
      "claims",
      "Claims to confirm",
      "Owners say these are done. The data can't show them, so you confirm from the evidence.",
      ["confirm_done", "reject_done"],
    ],
    [
      "escalations",
      "Escalations",
      "Slipped twice or overdue past the limit. Extend, or close with a reason.",
      ["extend", "close"],
    ],
    [
      "other",
      "Everything else",
      "Open actions you raised or own.",
      ["start", "claim_done"],
    ],
  ];

  // --- am-actions-ux --- the digest line follows the channels the digest really goes by (GET /my-day
  // digest: the person's own channel when it is on, else WhatsApp, else email; none → no sentence).
  const CHANNEL_WORDS = { whatsapp: "on WhatsApp", email: "by email" };
  function digestLine(channels) {
    const words = (channels || []).map((c) => CHANNEL_WORDS[c]).filter(Boolean);
    return words.length
      ? " You'll get the digest " + words.join(" and ") + "."
      : "";
  }
  // --- end am-actions-ux ---
  function fmtNext(iso) {
    const [day, hm] = iso.split("T");
    return ui.fmtDay(day) + " after the " + hm + " refresh";
  }

  async function render(ctx) {
    const selected = new Set();
    const rowsById = new Map();
    let data;

    async function load(note) {
      data = await ctx.api.myDay();
      if (!ctx.live()) return;
      paint();
      if (note) ui.toast(note);
    }
    function paint() {
      rowsById.clear();
      const s = data.sections;
      const total = SECTIONS.reduce((n, [k]) => n + s[k].length, 0);
      const unitNames = data.me.unitKeys
        .map((k) => ctx.units[k] || k)
        .join(", ");
      const lede = h(
        "p",
        { class: "ws-lede" },
        ui.fmtLong(data.today) +
          " · " +
          unitNames +
          " · " +
          (ui.ROLES[data.me.role] || data.me.role) +
          " · " +
          data.me.name,
      );
      const banners = data.dataDays
        .filter((d) => !d.complete)
        .map((d) =>
          ui.banner({
            tone: "amber",
            title:
              (ctx.units[d.unitKey] || d.unitKey) +
              ": incomplete data for " +
              ui.fmtDay(d.day) +
              ".",
            text:
              "The " +
              d.reason.replace(/^the /, "") +
              ". No proposals were raised from that day and data checks wait for a complete day.",
          }),
        );
      const tiles = h(
        "div",
        { class: "ws-tiles", role: "list", aria: { label: "What needs you" } },
        SECTIONS.map(([key, title]) =>
          h(
            "button",
            {
              type: "button",
              role: "listitem",
              class:
                "ws-tile" +
                (s[key].length && key !== "other" ? " has-items" : ""),
              onclick: () => {
                const sec = document.getElementById("ws-day-" + key);
                sec?.scrollIntoView({ behavior: "smooth", block: "start" });
                sec?.querySelector("h2")?.focus({ preventScroll: true });
              },
            },
            h("span", { class: "ws-tile-n" }, String(s[key].length)),
            h("span", { class: "ws-tile-t" }, title),
          ),
        ),
      );
      const sections = SECTIONS.map(([key, title, help, ops]) =>
        section(key, title, help, ops, s[key]),
      );
      const body = total
        ? sections
        : ui.emptyState({
            title: "Nothing needs you right now.",
            detail:
              "Next proposals: " +
              fmtNext(data.nextRefresh) +
              "." +
              digestLine(data.digest),
            action: ui.link("Open the action board", "#ws/board", "ws-btn"),
          });
      // am-actions-ux: leaders raise from My day, prefilled with their unit when they have one.
      const raise = data.me.isLeader
        ? h(
            "div",
            { class: "ws-day-raise" },
            ui.link(
              "Raise action",
              "#ws/raise" +
                (data.me.unitKeys.length === 1
                  ? "?unit=" + encodeURIComponent(data.me.unitKeys[0])
                  : ""),
              "ws-btn ws-btn-primary",
            ),
          )
        : null;
      ctx.paint(lede, raise, banners, tiles, body);
    }
    function section(key, title, help, ops, list) {
      const headId = "ws-day-h-" + key;
      const head = h(
        "div",
        { class: "ws-sec-head" },
        h(
          "h2",
          { id: headId, tabindex: "-1" },
          title,
          h(
            "span",
            { class: "ws-count", aria: { label: list.length + " items" } },
            String(list.length),
          ),
        ),
        h("p", { class: "ws-sec-help" }, help),
      );
      if (key === "proposals" && list.length > 1) head.append(bulkBar(list));
      const content = list.length
        ? h(
            "ul",
            { class: "ws-rows", aria: { labelledby: headId } },
            list.map((a) => {
              let row;
              const buttons = ws.ops
                .buttonsFor(a, {
                  order: ops,
                  small: true,
                  el: () => row,
                  onSaved: () => load(),
                })
                .slice(0, key === "proposals" ? 3 : 2);
              row = ui.listRow(a, {
                names: data.names,
                units: ctx.units,
                today: data.today,
                buttons,
                showOwner: key !== "due",
                select:
                  key === "proposals" && list.length > 1
                    ? {
                        checked: selected.has(a.actionId),
                        onChange: (on) => {
                          if (on) selected.add(a.actionId);
                          else selected.delete(a.actionId);
                          row.classList.toggle("is-selected", on);
                          syncBulk();
                        },
                      }
                    : null,
              });
              rowsById.set(a.actionId, row);
              return row;
            }),
          )
        : h(
            "p",
            { class: "ws-none" },
            key === "proposals"
              ? "Nothing waiting. Next proposals: " +
                  fmtNext(data.nextRefresh) +
                  "."
              : key === "due"
                ? "Nothing due in the next 3 days."
                : key === "claims"
                  ? "No claims waiting for you."
                  : key === "escalations"
                    ? "No escalations. Good."
                    : "Nothing else open.",
          );
      return h(
        "section",
        { class: "ws-sec", id: "ws-day-" + key, aria: { labelledby: headId } },
        head,
        content,
      );
    }
    let bulkBtn = null;
    let allBtn = null;
    function bulkBar(list) {
      bulkBtn = ui.button(
        "Accept selected (0)",
        () => {
          const chosen = list.filter((a) => selected.has(a.actionId));
          if (!chosen.length) return;
          ws.ops.bulkAccept(chosen, {
            rowFor: (id) => rowsById.get(id),
            onSaved: () => load(),
          });
          selected.clear();
          syncBulk();
        },
        { primary: true, small: true, disabled: true },
      );
      allBtn = ui.button(
        "Select all",
        () => {
          const all = selected.size < list.length;
          for (const a of list) {
            if (all) selected.add(a.actionId);
            else selected.delete(a.actionId);
            const row = rowsById.get(a.actionId);
            const c = row?.querySelector(".ws-check");
            if (c) c.checked = all;
            row?.classList.toggle("is-selected", all);
          }
          syncBulk();
        },
        { small: true },
      );
      return h("div", { class: "ws-bulk" }, allBtn, bulkBtn);
    }
    function syncBulk() {
      if (!bulkBtn) return;
      bulkBtn.textContent = "Accept selected (" + selected.size + ")";
      bulkBtn.disabled = !selected.size;
      if (allBtn)
        allBtn.textContent =
          selected.size && selected.size === data.sections.proposals.length
            ? "Clear selection"
            : "Select all";
    }
    ws.pages.day.onChanges = (changed) => {
      if (!ctx.live()) return;
      const who = data?.names?.[changed[0]?.updatedBy];
      void load(
        changed.length === 1
          ? "Updated just now" + (who ? " by " + who : "") + "."
          : changed.length + " actions changed just now.",
      );
    };
    await load();
  }

  ws.register("day", { title: "My day", render });
})();
