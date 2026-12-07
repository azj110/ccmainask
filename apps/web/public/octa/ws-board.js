/* global window, location, history, URLSearchParams, clearTimeout, setTimeout */
/*
 * Action board (lane am-workspace, US-1.22, principle 5): every action in my scope as a tree
 * (parent → children, with a roll-up on each parent) or as status columns. Filters for unit,
 * owner, type, status and due date live in the address, and can be saved as named views.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const KEYS = ["unit", "owner", "type", "status", "due", "q", "mine"];

  async function render(ctx) {
    const filter = {};
    for (const k of KEYS) if (ctx.query.get(k)) filter[k] = ctx.query.get(k);
    if (filter.mine) filter.mine = true;
    let mode = ctx.query.get("view") === "columns" ? "columns" : "tree";
    const expanded = new Set();
    let firstPaint = true;
    const [people, views] = await Promise.all([api.people(), api.savedViews()]);
    let savedViews = views;
    let data;
    const resultsHost = h("div", { class: "ws-board-results" });
    const rollHost = h("div", { class: "ws-rollups" });
    const countEl = h("p", { class: "ws-results-count", role: "status" });

    function syncAddress() {
      const q = new URLSearchParams();
      if (mode === "columns") q.set("view", "columns");
      for (const k of KEYS)
        if (filter[k]) q.set(k, filter[k] === true ? "1" : filter[k]);
      const hash = "#ws/board" + (q.toString() ? "?" + q : "");
      if (location.hash !== hash) history.replaceState(history.state, "", hash);
    }
    async function load() {
      data = await api.listActions(filter);
      if (!ctx.live()) return;
      if (firstPaint) {
        for (const a of data.all) if (a.parentId) expanded.add(a.parentId);
        firstPaint = false;
      }
      drawResults();
      drawRollups();
    }
    function drawResults() {
      const list = data.actions;
      countEl.textContent =
        list.length +
        " action" +
        (list.length === 1 ? "" : "s") +
        (Object.keys(filter).length
          ? " match these filters"
          : " in your units");
      const opts = {
        names: data.names,
        units: ctx.units,
        today: data.today,
        expanded,
        onToggle: (id) => {
          if (expanded.has(id)) expanded.delete(id);
          else expanded.add(id);
          drawResults();
          resultsHost
            .querySelector('[data-ws-row="' + id + '"] .ws-disclose')
            ?.focus();
        },
      };
      resultsHost.replaceChildren(
        !list.length
          ? ui.emptyState({
              title: "No actions match these filters.",
              detail:
                "Clear a filter, or raise an action if something is missing.",
              action: ui.button("Clear filters", () => setFilters({})),
            })
          : mode === "tree"
            ? ui.tree(list, opts)
            : ui.columns(list, opts),
      );
    }
    function drawRollups() {
      const t = data.today;
      const all = data.actions;
      rollHost.replaceChildren(
        h(
          "table",
          { class: "ws-table ws-stack ws-rollup-table no-sort" },
          h(
            "caption",
            { class: "ws-caption" },
            "By unit · open actions under the filters above",
          ),
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              [
                "Unit",
                "Open",
                "Overdue",
                "Waiting for answer",
                "Off track",
                "Landed or closed",
                "Data",
              ].map((c) => h("th", { scope: "col" }, c)),
            ),
          ),
          h(
            "tbody",
            null,
            data.units.map((u) => {
              const mine = all.filter((a) => a.unitKey === u.key);
              const open = mine.filter((a) =>
                api.constants.OPEN.includes(a.status),
              );
              const day = data.dataDays.find((d) => d.unitKey === u.key);
              const n = (x) => String(x);
              return h(
                "tr",
                null,
                h(
                  "th",
                  { scope: "row" },
                  h(
                    "button",
                    {
                      type: "button",
                      class: "ws-linkbtn",
                      onclick: () => setFilters({ ...filter, unit: u.key }),
                      aria: { label: "Show only " + u.label },
                    },
                    u.label,
                  ),
                ),
                h("td", { data: { label: "Open" } }, n(open.length)),
                h(
                  "td",
                  {
                    data: { label: "Overdue" },
                    class: open.some(
                      (a) => a.dueDate < t && a.status !== "proposed",
                    )
                      ? "ws-bad"
                      : null,
                  },
                  n(
                    open.filter((a) => a.dueDate < t && a.status !== "proposed")
                      .length,
                  ),
                ),
                h(
                  "td",
                  { data: { label: "Waiting" } },
                  n(open.filter((a) => a.status === "proposed").length),
                ),
                h(
                  "td",
                  { data: { label: "Off track" } },
                  n(
                    open.filter((a) =>
                      ["slipped", "escalated"].includes(a.status),
                    ).length,
                  ),
                ),
                h(
                  "td",
                  { data: { label: "Done" } },
                  n(
                    mine.filter((a) => ["landed", "closed"].includes(a.status))
                      .length,
                  ),
                ),
                h(
                  "td",
                  { data: { label: "Data" } },
                  day?.complete === false ? ui.unknown(day.reason) : "Complete",
                ),
              );
            }),
          ),
        ),
      );
    }
    function setFilters(next) {
      for (const k of KEYS) delete filter[k];
      Object.assign(filter, next);
      syncAddress();
      drawToolbar();
      void load();
    }
    const toolbar = h("div", {
      class: "ws-toolbar",
      role: "search",
      aria: { label: "Filter actions" },
    });
    function drawToolbar() {
      const search = h("input", {
        type: "search",
        class: "ws-input",
        placeholder: "Search titles, ids, targets",
        value: filter.q || "",
        data: { wsSearch: "1" },
        aria: { keyshortcuts: "/" },
      });
      let t;
      search.addEventListener("input", () => {
        clearTimeout(t);
        t = setTimeout(() => {
          if (search.value.trim()) filter.q = search.value.trim();
          else delete filter.q;
          syncAddress();
          void load();
        }, 200);
      });
      const pick = (label, key, options) => {
        const s = ui.select([["", "All"], ...options], filter[key] || "");
        s.addEventListener("change", () => {
          if (s.value) filter[key] = s.value;
          else delete filter[key];
          syncAddress();
          drawToolbar();
          void load();
        });
        return ui.field(label, s);
      };
      const viewSel = ui.select(
        [["", "Saved views…"], ...savedViews.map((v) => [v.id, v.name])],
        "",
        { aria: { label: "Saved views" } },
      );
      viewSel.addEventListener("change", () => {
        const v = savedViews.find((x) => x.id === viewSel.value);
        if (v) setFilters({ ...v.filter });
      });
      const saveBtn = ui.button(
        "Save view",
        async () => {
          const input = h("input", {
            type: "text",
            class: "ws-input",
            maxlength: "60",
            value: "",
          });
          const f = ui.field(
            "Name",
            input,
            "Saved for you only. It keeps the filters, not the results.",
          );
          ui.openDialog({
            title: "Save these filters as a view",
            body: f,
            actions: [
              { label: "Cancel", run: () => true },
              {
                label: "Save",
                primary: true,
                run: async () => {
                  const r = await api.saveView(input.value, { ...filter });
                  if (!r.ok) {
                    f.setError(r.message);
                    return false;
                  }
                  savedViews = await api.savedViews();
                  drawToolbar();
                  ui.toast("View saved: " + r.result.name, "green");
                  return true;
                },
              },
            ],
          });
        },
        { small: true, disabled: !Object.keys(filter).length },
      );
      toolbar.replaceChildren(
        h(
          "div",
          { class: "ws-toolbar-row" },
          ui.field("Search", search),
          ui.segmented(
            "Layout",
            [
              ["tree", "Tree"],
              ["columns", "Columns"],
            ],
            mode,
            (m) => {
              mode = m;
              syncAddress();
              drawToolbar();
              drawResults();
            },
          ),
          h("div", { class: "ws-views" }, viewSel, saveBtn),
        ),
        h(
          "div",
          { class: "ws-toolbar-row ws-filters" },
          pick(
            "Unit",
            "unit",
            data0.units.map((u) => [u.key, u.label]),
          ),
          pick(
            "Owner",
            "owner",
            people.map((p) => [p.userId, p.name]),
          ),
          pick("Type", "type", Object.entries(ui.TYPES)),
          pick(
            "Status",
            "status",
            Object.entries(ui.STATUS).map(([k, v]) => [k, v[0]]),
          ),
          pick("Due", "due", [
            ["overdue", "Overdue"],
            ["week", "Next 7 days"],
            ["month", "Next 30 days"],
          ]),
          Object.keys(filter).length
            ? ui.button("Clear filters", () => setFilters({}), { small: true })
            : null,
        ),
      );
    }
    const data0 = {
      units: Object.entries(ctx.units).map(([key, label]) => ({ key, label })),
    };
    drawToolbar();
    ctx.paint(toolbar, rollHost, countEl, resultsHost);
    ws.pages.board.onChanges = (changed) => {
      if (!ctx.live()) return;
      void load().then(() =>
        ui.toast(
          changed.length === 1
            ? "An action changed just now."
            : changed.length + " actions changed just now.",
        ),
      );
    };
    await load();
  }

  ws.register("board", { title: "Action board", render });
})();
