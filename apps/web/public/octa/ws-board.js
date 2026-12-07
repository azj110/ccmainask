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
  // --- am-actions-ux --- whose, deleted (process admins), sort; all in the address and saved views
  KEYS.push("who", "deleted", "sort");
  // --- end am-actions-ux ---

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
    // am-actions-ux: bulk reassign / extend due over the actions this person may edit.
    const chosen = new Set();
    const bulkHost = h("div", {
      class: "ws-bulk ws-board-bulk",
      role: "group",
      aria: { label: "Selected actions" },
    });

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
      for (const id of [...chosen])
        if (!list.some((a) => a.actionId === id)) chosen.delete(id);
      drawBulk();
      const opts = {
        names: data.names,
        units: ctx.units,
        today: data.today,
        expanded,
        selectFor: (a) =>
          a.allowed?.includes("edit")
            ? {
                checked: chosen.has(a.actionId),
                onChange: (on) => {
                  if (on) chosen.add(a.actionId);
                  else chosen.delete(a.actionId);
                  resultsHost
                    .querySelector('[data-ws-row="' + a.actionId + '"]')
                    ?.classList.toggle("is-selected", on);
                  drawBulk();
                },
              }
            : null,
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
    // ---- bulk (am-actions-ux): each action previewed on its own, one summary, confirm all ----------
    function drawBulk() {
      if (!chosen.size) return void bulkHost.replaceChildren();
      bulkHost.replaceChildren(
        h("span", { class: "ws-sub" }, chosen.size + " selected"),
        ui.button("Reassign…", () => bulk("owner"), { small: true }),
        ui.button("Extend due…", () => bulk("due"), { small: true }),
        ui.button(
          "Clear selection",
          () => {
            chosen.clear();
            drawResults();
          },
          { small: true },
        ),
      );
    }
    async function bulk(kind) {
      const list = data.actions.filter((a) => chosen.has(a.actionId));
      const control =
        kind === "owner"
          ? ui.select(
              [["", "Pick a person"], ...people.map((p) => [p.userId, p.name])],
              "",
            )
          : h("input", { type: "date", class: "ws-input", min: data.today });
      const f = ui.field(
        kind === "owner" ? "New owner" : "New due date",
        control,
        kind === "owner"
          ? "Each new owner is told the action is theirs now."
          : "Owners are told the new date.",
      );
      let previews = null;
      await new Promise((resolve) =>
        ui.openDialog({
          title:
            (kind === "owner" ? "Reassign " : "Extend the due date of ") +
            list.length +
            " action" +
            (list.length === 1 ? "" : "s"),
          describe:
            "You see what changes for each one before anything is saved.",
          body: f,
          actions: [
            { label: "Cancel", run: () => true },
            {
              label: "Preview",
              primary: true,
              run: async () => {
                if (!control.value) {
                  f.setError(
                    kind === "owner" ? "Pick a person." : "Pick a date.",
                  );
                  return false;
                }
                previews = [];
                for (const a of list)
                  previews.push({
                    a,
                    r: await api.previewEdit(
                      a.actionId,
                      kind === "owner"
                        ? { ownerId: control.value }
                        : { dueDate: control.value },
                    ),
                  });
                return true;
              },
            },
          ],
          onClose: resolve,
        }),
      );
      if (!previews) return;
      const ok = previews.filter((x) => x.r.ok);
      const bad = previews.filter((x) => !x.r.ok);
      const summary = h(
        "div",
        null,
        h(
          "ul",
          { class: "ws-bulk-list" },
          previews.map(({ a, r }) =>
            h(
              "li",
              { class: r.ok ? null : "ws-bad" },
              h("b", null, a.actionId + " "),
              a.title,
              h(
                "span",
                { class: "ws-sub" },
                r.ok
                  ? " · " +
                      (kind === "owner"
                        ? (data.names[a.ownerId] || a.ownerId) +
                          " → " +
                          (data.names[control.value] || control.value)
                        : ui.fmtDay(a.dueDate) +
                          " → " +
                          ui.fmtDay(control.value))
                  : " · skipped: " +
                      (Object.values(r.errors || {})[0] || r.message),
              ),
            ),
          ),
        ),
      );
      if (!ok.length) {
        ui.openDialog({
          title: "None of these can change",
          body: summary,
          actions: [{ label: "Close", primary: true, run: () => true }],
        });
        return;
      }
      const res = await ui.confirmPreview({
        title:
          "Save " +
          ok.length +
          " change" +
          (ok.length === 1 ? "" : "s") +
          (bad.length ? " (" + bad.length + " skipped)" : "") +
          "?",
        preview: {
          warnings: [
            ...new Set(ok.flatMap((x) => x.r.preview.warnings || [])),
          ].slice(0, 5),
        },
        body: summary,
        confirmLabel: "Save all",
        onConfirm: async () => {
          let failed = 0;
          for (const { r } of ok) {
            const out = await api.confirm({
              token: r.preview.token,
              idempotencyKey: "bulk-" + r.preview.token.slice(0, 40),
            });
            if (!out?.ok) failed += 1;
          }
          return failed
            ? {
                ok: false,
                message:
                  failed +
                  " not saved; they changed since the preview. The rest are saved.",
              }
            : { ok: true };
        },
      });
      chosen.clear();
      await load();
      if (res?.ok)
        ui.toast(
          ok.length + " saved. Each thread keeps the old value.",
          "green",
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
      function sortPick() {
        const s = ui.select(
          [
            ["", "Due date"],
            ["updated", "Last changed"],
            ["created", "Newest first"],
            ["status", "Needs attention first"],
          ],
          filter.sort || "",
        );
        s.addEventListener("change", () => {
          if (s.value) filter.sort = s.value;
          else delete filter.sort;
          syncAddress();
          void load();
        });
        return ui.field("Sort", s);
      }
      function deletedToggle() {
        const box = h("input", {
          type: "checkbox",
          checked: filter.deleted ? true : null,
          onchange: () => {
            if (box.checked) filter.deleted = "1";
            else delete filter.deleted;
            syncAddress();
            void load();
          },
        });
        return h(
          "label",
          {
            class: "ws-check-label",
            title: "Only deleted actions; restore from the action page",
          },
          box,
          " Deleted",
        );
      }
      const raise = ctx.me.isLeader
        ? ui.link(
            "Raise action",
            "#ws/raise" +
              (filter.unit ? "?unit=" + encodeURIComponent(filter.unit) : ""),
            "ws-btn ws-btn-primary ws-btn-sm",
          )
        : null;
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
          h("div", { class: "ws-views" }, viewSel, saveBtn, raise),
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
          // --- am-actions-ux ---
          pick("Whose", "who", [
            ["owned", "I own"],
            ["raised", "I raised"],
            ["verify", "For me to verify"],
          ]),
          sortPick(),
          ctx.me.isProcessAdmin ? deletedToggle() : null,
          // --- end am-actions-ux ---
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
    ctx.paint(toolbar, rollHost, countEl, bulkHost, resultsHost);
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
