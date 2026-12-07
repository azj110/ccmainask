/* global window, crypto */
/*
 * Settings (lane am-workspace, Flow 1.5, US-1.17 – US-1.19). Current, best-practice and
 * proposed values side by side, a 30-day simulation, a start date, version history and a
 * one-step rollback. Process admins change everything; Unit Heads only unit-level settings
 * for their own unit. A value outside the allowed range is refused before the preview.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "k-" + Date.now() + "-" + Math.random().toString(36).slice(2);

  // am-ledger-tools: the real definitions add list kinds (days, e-mail addresses), typed as text.
  const isList = (a) =>
    a.kind === "days" ||
    a.kind === "emails" ||
    a.kind === "words" ||
    a.kind === "pairs";
  const allowedText = (a) =>
    a.kind === "enum"
      ? "One of " + a.values.join(", ")
      : a.kind === "days"
        ? "Days as YYYY-MM-DD, comma separated"
        : a.kind === "emails"
          ? "Up to " + a.max + " e-mail addresses, comma separated"
          : a.kind === "words"
            ? "Up to " + a.max + " words, comma separated"
            : a.kind === "pairs"
              ? "Up to " +
                a.max +
                " patientId=userId pairs, comma separated (empty for none)"
              : a.min + " to " + a.max + (a.kind === "hours" ? " hours" : "");
  const show = (v, def) =>
    v == null ? "—" : String(v) + (def.allowed.kind === "hours" ? " h" : "");
  const signed = (n) => (n > 0 ? "+" + n : String(n));

  function card(item, ctx, names, reload) {
    const def = item.definition;
    const cur = item.current;
    const id = "ws-set-" + def.key.replace(/\W/g, "-");
    const sim = h("div", { class: "ws-sim", aria: { live: "polite" } });
    const histId = id + "-hist";
    const may = item.canChange;
    let proposed;
    let valueField;
    let startField;
    let valueInput;
    let startInput;
    if (may.ok) {
      valueInput =
        def.allowed.kind === "enum"
          ? ui.select(
              def.allowed.values.map((v) => [v, v]),
              cur?.value,
            )
          : isList(def.allowed)
            ? h("input", {
                type: "text",
                class: "ws-input",
                value: cur?.value ?? "",
              })
            : h("input", {
                type: "number",
                class: "ws-input",
                step: "1",
                min: def.allowed.min,
                max: def.allowed.max,
                value: cur?.value ?? "",
              });
      startInput = h("input", {
        type: "date",
        class: "ws-input",
        min: ctx.today,
        value: api.addDays(ctx.today, 1),
      });
      valueField = ui.field(
        "New value",
        valueInput,
        "Allowed: " + allowedText(def.allowed) + ".",
      );
      startField = ui.field("Starts on", startInput);
      // --- am-admin-gaps --- a setting with no cheap replay says so, with the reason, instead of a button.
      const simOff = item.simulation && item.simulation.available === false;
      // --- end am-admin-gaps ---
      const simulate = simOff
        ? h(
            "p",
            { class: "ws-hint" },
            "Simulation not available: " + item.simulation.reason,
          )
        : ui.button(
            "Simulate last 30 days",
            async () => {
              valueField.setError("");
              sim.replaceChildren(ui.loading("Replaying the last 30 days…"));
              const r = await api.simulate(
                def.key,
                item.unitKey,
                valueInput.value,
              );
              if (!r.ok) {
                valueField.setError(r.message);
                sim.replaceChildren();
                return;
              }
              const d = r.report.deltas;
              // --- am-admin-gaps --- a replay that does not count a kind says so (null), never 0; details and a
              // note explain what was counted (detection findings, worklist rows, incomplete feed days).
              const counted = (n) => n !== null && n !== undefined;
              const none =
                ![d.proposals, d.escalations, d.reminders].some(
                  (n) => n !== 0 && n !== null && n !== undefined,
                ) &&
                !(r.report.details || []).some((x) => x.current !== x.proposed);
              const extra = h(
                "div",
                null,
                r.report.details?.length
                  ? h(
                      "ul",
                      { class: "ws-sim-list" },
                      r.report.details.map((x) =>
                        h(
                          "li",
                          null,
                          h("b", null, x.label + ": "),
                          (x.current ?? "?") +
                            " now, " +
                            (x.proposed ?? "?") +
                            " with " +
                            show(valueInput.value, def),
                        ),
                      ),
                    )
                  : null,
                r.report.note
                  ? h("p", { class: "ws-hint" }, r.report.note)
                  : null,
              );
              // --- end am-admin-gaps ---
              sim.replaceChildren(
                h(
                  "div",
                  { class: "ws-sim-out" },
                  h(
                    "p",
                    null,
                    h(
                      "b",
                      null,
                      "If " +
                        show(valueInput.value, def) +
                        " had applied for the last " +
                        r.report.days +
                        " days:",
                    ),
                  ),
                  none
                    ? h(
                        "p",
                        null,
                        "No difference in proposals, escalations or reminders.",
                      )
                    : h(
                        "ul",
                        { class: "ws-sim-list" },
                        [
                          ["proposals", d.proposals],
                          ["escalations", d.escalations],
                          ["reminders", d.reminders],
                        ].map(([k, n]) =>
                          counted(n)
                            ? h(
                                "li",
                                null,
                                h("b", null, signed(n)),
                                " " + k + (n ? "" : " (no change)"),
                              )
                            : h("li", null, k + ": not counted by this replay"),
                        ),
                      ),
                  extra,
                ),
              );
            },
            { small: true },
          );
      const apply = ui.button(
        "Preview change",
        async () => {
          valueField.setError("");
          startField.setError("");
          const r = await api.previewSetting(
            def.key,
            item.unitKey,
            valueInput.value,
            startInput.value,
            "",
          );
          if (!r.ok) {
            if (r.errors?.value) valueField.setError(r.errors.value);
            else if (r.errors?.startsOn) startField.setError(r.errors.startsOn);
            else ui.toast(r.message, "red");
            return;
          }
          const p = r.preview;
          const note = h("input", {
            type: "text",
            class: "ws-input",
            maxlength: "300",
          });
          const key = newKey();
          const saved = await ui.confirmPreview({
            title: "Apply " + def.key + "?",
            preview: p,
            body: h(
              "div",
              null,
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
                    h("th", { scope: "col" }, "Now"),
                    h("th", { scope: "col" }, "After"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  h(
                    "tr",
                    { class: "is-changed" },
                    h("th", { scope: "row" }, "Value"),
                    h("td", null, show(p.current?.value, def)),
                    h("td", null, show(p.proposed.value, def)),
                  ),
                  h(
                    "tr",
                    null,
                    h("th", { scope: "row" }, "Version"),
                    h("td", null, p.current ? "v" + p.current.version : "—"),
                    h("td", null, "v" + p.proposed.version),
                  ),
                  h(
                    "tr",
                    null,
                    h("th", { scope: "row" }, "Starts"),
                    h(
                      "td",
                      null,
                      p.current ? ui.fmtDay(p.current.startsOn) : "—",
                    ),
                    h("td", null, ui.fmtDay(p.proposed.startsOn)),
                  ),
                  h(
                    "tr",
                    null,
                    h("th", { scope: "row" }, "Applies to"),
                    h(
                      "td",
                      { colspan: "2" },
                      item.unitKey
                        ? ctx.units[item.unitKey]
                        : "Every unit (group level)",
                    ),
                  ),
                ),
              ),
              ui.field("Why (kept in the history)", note),
            ),
            confirmLabel: "Apply change",
            onConfirm: async () => {
              if (note.value.trim()) {
                const again = await api.previewSetting(
                  def.key,
                  item.unitKey,
                  valueInput.value,
                  startInput.value,
                  note.value.trim(),
                );
                if (!again.ok) return again;
                return api.confirm({
                  token: again.preview.token,
                  idempotencyKey: key,
                });
              }
              return api.confirm({ token: p.token, idempotencyKey: key });
            },
          });
          if (saved?.ok) {
            ui.toast(
              def.key +
                " is now v" +
                saved.result.version +
                " from " +
                ui.fmtDay(saved.result.startsOn) +
                ".",
              "green",
            );
            reload();
          }
        },
        { primary: true, small: true },
      );
      proposed = h(
        "div",
        { class: "ws-set-col ws-set-proposed" },
        h("p", { class: "ws-label" }, "Proposed"),
        valueField,
        startField,
        h("div", { class: "ws-btnrow" }, simulate, apply),
      );
    } else {
      proposed = h(
        "div",
        { class: "ws-set-col ws-set-proposed" },
        h("p", { class: "ws-label" }, "Proposed"),
        h("p", { class: "ws-hint" }, "Read-only for you. " + may.reason),
      );
    }
    const history = item.history.length
      ? h(
          "details",
          { class: "ws-history", id: histId },
          h("summary", null, "Version history (" + item.history.length + ")"),
          h(
            "ol",
            { class: "ws-versions" },
            item.history.map((v, i) =>
              h(
                "li",
                null,
                h(
                  "b",
                  null,
                  "v" +
                    v.version +
                    (v.inherited ? " · group" : "") +
                    ": " +
                    show(v.value, def),
                ),
                h(
                  "span",
                  { class: "ws-sub" },
                  " · " +
                    (names[v.changedBy] || "Unknown") +
                    " · " +
                    ui.fmtTime(v.changedAt, ctx.today) +
                    " · from " +
                    ui.fmtDay(v.startsOn),
                ),
                v.note ? h("p", { class: "ws-hint" }, v.note) : null,
                may.ok && !v.inherited && i > 0
                  ? ui.button("Roll back to v" + v.version, () => rollback(v), {
                      small: true,
                    })
                  : i === 0 && !v.inherited
                    ? h("span", { class: "ws-chip ws-tone-green" }, "Live")
                    : null,
              ),
            ),
          ),
        )
      : null;
    function rollback(v) {
      ui.openDialog({
        title: "Roll back " + def.key + " to v" + v.version + "?",
        describe:
          "The value goes back to " +
          show(v.value, def) +
          " from today. It is logged as a new version, and the other process admin is told.",
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Roll back",
            primary: true,
            run: async ({ message }) => {
              const r = await api.rollback(def.key, item.unitKey, v.version);
              if (!r.ok) {
                message.textContent = r.message;
                return false;
              }
              ui.toast(
                "Rolled back. " + def.key + " is v" + r.result.version + ".",
                "green",
              );
              reload();
              return true;
            },
          },
        ],
      });
    }
    const differs = cur && String(cur.value) !== String(def.bestPractice);
    return h(
      "section",
      { class: "ws-card ws-setting", aria: { labelledby: id } },
      h(
        "div",
        { class: "ws-card-row" },
        h("h2", { class: "ws-card-h", id }, def.description),
        h(
          "span",
          { class: "ws-chip ws-tone-neutral" },
          def.level === "unit" ? "Unit level" : "Group level",
        ),
      ),
      h("p", { class: "ws-key" }, def.key),
      // --- am-admin-gaps --- an empty owner address: alarms and tickets are only logged until one is set.
      item.warning
        ? ui.banner({ tone: "amber", title: "Not set", text: item.warning })
        : null,
      // --- end am-admin-gaps ---
      h(
        "div",
        { class: "ws-set-cols" },
        h(
          "div",
          { class: "ws-set-col" },
          h("p", { class: "ws-label" }, "Current"),
          cur
            ? h("p", { class: "ws-big" }, show(cur.value, def))
            : ui.unknown("never set"),
          cur
            ? h(
                "p",
                { class: "ws-sub" },
                (cur.inherited ? "Group default · " : "") +
                  "v" +
                  cur.version +
                  " since " +
                  ui.fmtDay(cur.startsOn) +
                  " · " +
                  (names[cur.changedBy] || "Unknown"),
              )
            : null,
        ),
        h(
          "div",
          { class: "ws-set-col" },
          h("p", { class: "ws-label" }, "Best practice"),
          h("p", { class: "ws-big" }, show(def.bestPractice, def)),
          h(
            "p",
            { class: differs ? "ws-warn-text" : "ws-sub" },
            differs ? "Current differs from best practice" : "Current matches",
          ),
        ),
        proposed,
      ),
      sim,
      history,
    );
  }

  async function render(ctx) {
    let unitKey =
      ctx.query.get("unit") ||
      (ctx.me.role === "unit-head" ? ctx.me.unitKeys[0] : null);
    const names = {};
    async function load() {
      const [s, people] = await Promise.all([
        api.settings(unitKey),
        api.people(),
      ]);
      for (const p of people) names[p.userId] = p.name;
      names["u-admin"] = names["u-admin"] || "Prodigy support";
      if (!ctx.live()) return;
      unitKey = s.unitKey;
      const unitSel = ui.select(
        [["", "Group defaults"], ...s.units.map((u) => [u.key, u.label])],
        unitKey || "",
      );
      unitSel.addEventListener("change", () => {
        unitKey = unitSel.value || null;
        void load();
      });
      const who = s.me.isProcessAdmin
        ? "You are a process admin: you can change every setting. The other process admin is told of each change."
        : s.me.role === "unit-head"
          ? "You can change unit-level settings for your own unit. Group-level settings are read-only for you."
          : "Read-only for your role.";
      ctx.paint(
        h("p", { class: "ws-lede" }, who),
        h(
          "div",
          { class: "ws-toolbar" },
          h(
            "div",
            { class: "ws-toolbar-row" },
            ui.field(
              "Unit-level values for",
              unitSel,
              "Unit-level settings can differ per unit; the rest apply to every unit.",
            ),
          ),
        ),
        s.items.map((item) => card(item, ctx, names, () => void load())),
      );
    }
    await load();
  }

  ws.register("settings", {
    title: "Settings",
    allow: (me) => me.isProcessAdmin || me.role === "unit-head",
    render,
  });
})();
