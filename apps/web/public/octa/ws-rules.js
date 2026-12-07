/* global window, crypto */
/*
 * Rules (lane am-admin-gaps). Three things on one page:
 *  - Run detection now: a leader runs the daily detection for one of their units and a finished day, through
 *    the same job the schedule uses. Preview first; refused while the day's data is incomplete, when the day
 *    already ran, or past the hourly limit (detection.run_now_per_hour).
 *  - Built-in detection rules: each rule's switch and the thresholds it reads are settings, so a change is a
 *    settings preview and confirm, versioned, with roll back and "who changed what".
 *  - CARE's own rules (process admins): list, versions, simulate, define a new threshold, apply a version
 *    (which is also how an older version comes back) and retire, each through preview and confirm.
 * Codes, counts and names of staff only: never a patient detail.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api || !api.detectionRules) return;
  const { h } = ui;
  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "r-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const refusalText = (r) =>
    r?.message ||
    (r?.error ? "The server refused it (" + r.error + ")." : "Not available.");
  const RULE_NAMES = {
    "admission-gap": "Admission gap",
    "advice-gap": "Advice gap",
    "compliance-gap": "Compliance gap",
  };
  const STATE = {
    draft: ["Draft (not running)", "amber"],
    applied: ["Running", "green"],
    retired: ["Retired", "grey"],
  };
  const chip = (text, tone) =>
    h("span", { class: "ws-chip ws-tone-" + (tone || "neutral") }, text);
  const scroll = (label, table) =>
    h(
      "div",
      { class: "ws-jscroll", tabindex: "0", role: "region", aria: { label } },
      table,
    );
  function section(id, title, help, ...content) {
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
  const counted = (counts) =>
    Object.entries(counts || {})
      .map(([k, n]) => n + " " + k.replace(/_/g, " "))
      .join(", ") || "nothing proposed";

  // ---------------------------------------------------------------- run detection now

  function runNow(ctx, names) {
    const units = (ctx.me.unitKeys || []).filter((u) => ctx.units[u]);
    if (!units.length)
      return section(
        "ws-r-run",
        "Run detection now",
        null,
        ui.unknown("you have no units"),
      );
    const unit = ui.select(
      units.map((u) => [u, ctx.units[u]]),
      ctx.query.get("unit") || units[0],
    );
    const yesterday = api.addDays(ctx.today, -1);
    const day = h("input", {
      type: "date",
      class: "ws-input",
      max: yesterday,
      value: yesterday,
    });
    const dayField = ui.field(
      "Data day",
      day,
      "A finished day: yesterday or within the catch-up window.",
    );
    const runs = h("div", { aria: { live: "polite" } }, ui.loading());
    async function loadRuns() {
      runs.replaceChildren(ui.loading("Reading recent runs…"));
      const r = await api.detectionRuns(unit.value);
      if (!ctx.live()) return;
      if (!r.ok) {
        runs.replaceChildren(ui.unknown(refusalText(r)));
        return;
      }
      runs.replaceChildren(
        !r.configured
          ? ui.banner({
              tone: "amber",
              title: "Detection is not set up here.",
              text: "The job's data connection is missing, so nothing can run now.",
            })
          : null,
        h(
          "p",
          { class: "ws-hint" },
          r.usedThisHour +
            " of " +
            r.perHour +
            " on-demand run" +
            (r.perHour === 1 ? "" : "s") +
            " used this hour for " +
            r.unit +
            ".",
        ),
        scroll(
          "Recent detection runs",
          h(
            "table",
            { class: "ws-table" },
            h(
              "caption",
              { class: "ws-caption" },
              "Detection for " +
                r.unit +
                ", the last " +
                r.days.length +
                " days",
            ),
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                ["Day", "Data", "Detection"].map((t) =>
                  h("th", { scope: "col" }, t),
                ),
              ),
            ),
            h(
              "tbody",
              null,
              r.days.map((x) =>
                h(
                  "tr",
                  null,
                  h("th", { scope: "row" }, ui.fmtDay(x.day)),
                  h(
                    "td",
                    null,
                    x.data === "complete"
                      ? chip("Complete", "green")
                      : x.data === "not checked"
                        ? chip("Not checked", "neutral")
                        : chip(
                            x.data.replace(/^incomplete: /, "Incomplete: "),
                            "amber",
                          ),
                  ),
                  h(
                    "td",
                    null,
                    x.ran
                      ? "Ran " +
                          ui.fmtTime(x.ran.at, ctx.today) +
                          " · " +
                          counted(x.ran.counts)
                      : "Not run",
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
    unit.addEventListener("change", loadRuns);
    const go = ui.button(
      "Preview run",
      async () => {
        dayField.setError("");
        const r = await api.previewDetectionRun(unit.value, day.value);
        if (!r.ok) {
          dayField.setError(refusalText(r));
          return;
        }
        const p = r.preview;
        const key = newKey();
        const done = await ui.confirmPreview({
          title:
            "Run detection for " +
            p.proposed.unit +
            " on " +
            ui.fmtDay(p.proposed.day) +
            "?",
          preview: p,
          body: h(
            "dl",
            { class: "ws-dl" },
            h("dt", null, "Unit"),
            h("dd", null, p.proposed.unit),
            h("dt", null, "Data day"),
            h("dd", null, ui.fmtDay(p.proposed.day)),
            h("dt", null, "Rules switched on"),
            h(
              "dd",
              null,
              p.proposed.rules.length
                ? p.proposed.rules.map((n) => RULE_NAMES[n] || n).join(", ")
                : "None (nothing will be proposed)",
            ),
          ),
          confirmLabel: "Run detection",
          onConfirm: () => api.confirm({ token: p.token, idempotencyKey: key }),
        });
        if (done?.ok) {
          const res = done.result || {};
          ui.toast(
            res.status === "already_ran"
              ? "That day had already run; nothing new."
              : "Detection ran: " +
                  (res.actionIds?.length || 0) +
                  " new proposal" +
                  (res.actionIds?.length === 1 ? "" : "s") +
                  ".",
            "green",
          );
          loadRuns();
        }
      },
      { primary: true },
    );
    loadRuns();
    void names;
    return section(
      "ws-r-run",
      "Run detection now",
      "Runs the daily detection for one unit and day, exactly as the schedule does. It will not run on a day whose data is incomplete, or twice for the same day.",
      h(
        "div",
        { class: "ws-toolbar" },
        h(
          "div",
          { class: "ws-toolbar-row ws-filters" },
          ui.field("Unit", unit),
          dayField,
          h("div", { class: "ws-btnrow" }, go),
        ),
      ),
      runs,
    );
  }

  // ---------------------------------------------------------------- built-in rules

  function settingRow(ctx, s, names, reload) {
    const show = (v) => (v == null ? "—" : String(v));
    const label = s.key.replace(/^detection\./, "");
    const controls = [];
    if (s.canChange.ok) {
      const input =
        s.allowed.kind === "enum"
          ? ui.select(
              s.allowed.values.map((v) => [v, v]),
              s.value,
            )
          : h("input", {
              type: "number",
              class: "ws-input ws-input-sm",
              min: s.allowed.min,
              max: s.allowed.max,
              step: "1",
              value: s.value,
              aria: { label: "New value for " + s.key },
            });
      controls.push(
        input,
        ui.button(
          "Preview",
          async () => {
            const startsOn = api.addDays(ctx.today, 1);
            const r = await api.previewSetting(
              s.key,
              null,
              input.value,
              startsOn,
              "",
            );
            if (!r.ok)
              return ui.toast(r.errors?.value || refusalText(r), "red");
            const p = r.preview;
            const key = newKey();
            const done = await ui.confirmPreview({
              title: "Change " + s.key + "?",
              preview: p,
              body: h(
                "dl",
                { class: "ws-dl" },
                h("dt", null, "Now"),
                h("dd", null, show(p.current?.value ?? s.value)),
                h("dt", null, "After"),
                h(
                  "dd",
                  null,
                  show(p.proposed.value) + " (v" + p.proposed.version + ")",
                ),
                h("dt", null, "From"),
                h("dd", null, ui.fmtDay(p.proposed.startsOn)),
                h("dt", null, "Applies to"),
                h("dd", null, "Every unit (group level)"),
              ),
              confirmLabel: "Apply change",
              onConfirm: () =>
                api.confirm({ token: p.token, idempotencyKey: key }),
            });
            if (done?.ok) {
              ui.toast(
                s.key + " is now v" + done.result.version + ".",
                "green",
              );
              reload();
            }
          },
          { small: true },
        ),
      );
      if (s.history.length > 1)
        controls.push(
          ui.button(
            "Roll back",
            async () => {
              const r = await api.previewRollback(s.key, null);
              if (!r.ok) return ui.toast(refusalText(r), "red");
              const p = r.preview;
              const key = newKey();
              const done = await ui.confirmPreview({
                title: "Roll back " + s.key + "?",
                preview: p,
                body: h(
                  "dl",
                  { class: "ws-dl" },
                  h("dt", null, "Now"),
                  h("dd", null, show(p.current?.value)),
                  h("dt", null, "Back to"),
                  h("dd", null, show(p.proposed?.value)),
                ),
                confirmLabel: "Roll back",
                onConfirm: () =>
                  api.confirm({ token: p.token, idempotencyKey: key }),
              });
              if (done?.ok) {
                ui.toast("Rolled back " + s.key + ".", "green");
                reload();
              }
            },
            { small: true },
          ),
        );
    }
    return h(
      "tr",
      null,
      h(
        "th",
        { scope: "row" },
        label,
        h("div", { class: "ws-sub" }, s.description),
      ),
      h(
        "td",
        null,
        h("b", null, show(s.value)),
        h(
          "div",
          { class: "ws-sub" },
          s.source === "best_practice"
            ? "Best practice"
            : "v" +
                s.version +
                (s.history[0]
                  ? " · " +
                    (names[s.history[0].changedBy] || s.history[0].changedBy)
                  : ""),
        ),
      ),
      h("td", null, show(s.bestPractice)),
      h(
        "td",
        null,
        s.canChange.ok
          ? h("div", { class: "ws-btnrow" }, controls)
          : h("span", { class: "ws-hint" }, s.canChange.reason),
      ),
    );
  }

  function settingsTable(ctx, caption, rows, names, reload) {
    return scroll(
      caption,
      h(
        "table",
        { class: "ws-table" },
        h("caption", { class: "ws-caption" }, caption),
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            ["Setting", "In force", "Best practice", "Change"].map((t) =>
              h("th", { scope: "col" }, t),
            ),
          ),
        ),
        h(
          "tbody",
          null,
          rows.map((s) => settingRow(ctx, s, names, reload)),
        ),
      ),
    );
  }

  function builtin(ctx, b, names, reload) {
    if (!b.ok)
      return section(
        "ws-r-builtin",
        "Detection rules",
        null,
        ui.unknown(refusalText(b)),
      );
    const cards = b.rules.map((r) =>
      h(
        "article",
        { class: "ws-card", aria: { label: RULE_NAMES[r.name] || r.name } },
        h(
          "div",
          { class: "ws-card-row" },
          h("h3", { class: "ws-card-h" }, RULE_NAMES[r.name] || r.name),
          r.on ? chip("On", "green") : chip("Off", "grey"),
        ),
        h("p", { class: "ws-hint" }, r.what),
        settingsTable(
          ctx,
          (RULE_NAMES[r.name] || r.name) + " settings",
          [r.switch, ...r.thresholds],
          names,
          reload,
        ),
      ),
    );
    const who = b.changes.length
      ? scroll(
          "Who changed what",
          h(
            "table",
            { class: "ws-table" },
            h("caption", { class: "ws-caption" }, "Newest first"),
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                ["When", "Who", "Setting", "Value", "Why"].map((t) =>
                  h("th", { scope: "col" }, t),
                ),
              ),
            ),
            h(
              "tbody",
              null,
              b.changes.map((c) =>
                h(
                  "tr",
                  null,
                  h("td", null, ui.fmtTime(c.changedAt, ctx.today)),
                  h("td", null, names[c.changedBy] || c.changedBy),
                  h("th", { scope: "row" }, c.key + " v" + c.version),
                  h("td", null, String(c.value)),
                  h("td", null, c.note || "—"),
                ),
              ),
            ),
          ),
        )
      : ui.emptyState({
          title: "No changes yet.",
          detail: "Every rule runs on best practice until someone changes it.",
        });
    return [
      section(
        "ws-r-builtin",
        "Detection rules",
        "Each rule's switch and thresholds are settings: a change starts tomorrow, is a new version, and the other process admin is told.",
        ...cards,
      ),
      section(
        "ws-r-shared",
        "Shared by every rule",
        null,
        settingsTable(
          ctx,
          "Shared detection settings",
          b.shared,
          names,
          reload,
        ),
      ),
      section("ws-r-who", "Who changed what", null, who),
    ];
  }

  // ---------------------------------------------------------------- CARE rules

  async function careRuleOp(ctx, body, title, label) {
    const r = await api.previewCareRule(body);
    if (!r.ok) return ui.toast(refusalText(r), "red");
    const p = r.preview;
    const key = newKey();
    const done = await ui.confirmPreview({
      title,
      preview: p,
      body: h(
        "dl",
        { class: "ws-dl" },
        h("dt", null, "Now"),
        h(
          "dd",
          null,
          p.current
            ? (STATE[p.current.state] || [p.current.state])[0] +
                " · v" +
                p.current.version +
                " · " +
                p.current.condition
            : "New rule",
        ),
        h("dt", null, "After"),
        h(
          "dd",
          null,
          p.proposed?.state
            ? (STATE[p.proposed.state] || [p.proposed.state])[0]
            : "A new version (draft until applied)",
        ),
      ),
      confirmLabel: label,
      onConfirm: () => api.confirm({ token: p.token, idempotencyKey: key }),
    });
    if (done?.ok) {
      ui.toast(label + ": done.", "green");
      ctx.refresh();
    }
  }

  async function careList(ctx) {
    const r = await api.careRules();
    if (!r.ok)
      return section(
        "ws-r-care",
        "CARE rules",
        null,
        ui.unknown(refusalText(r)),
      );
    return section(
      "ws-r-care",
      "CARE rules",
      "Rules a process admin defines on top of the built-in ones. A new threshold is a new version; it runs only once applied.",
      r.rules.length
        ? scroll(
            "CARE rules",
            h(
              "table",
              { class: "ws-table" },
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  ["Rule", "Measure", "Condition", "State", "Version"].map(
                    (t) => h("th", { scope: "col" }, t),
                  ),
                ),
              ),
              h(
                "tbody",
                null,
                r.rules.map((x) =>
                  h(
                    "tr",
                    null,
                    h(
                      "th",
                      { scope: "row" },
                      ui.link(
                        x.name,
                        "#ws/rules/" + encodeURIComponent(x.id),
                        "ws-row-link",
                      ),
                    ),
                    h("td", null, x.measure),
                    h("td", null, x.condition),
                    h(
                      "td",
                      null,
                      chip(...(STATE[x.state] || [x.state, "neutral"])),
                    ),
                    h(
                      "td",
                      null,
                      "v" +
                        x.version +
                        (x.activeVersion
                          ? " (running v" + x.activeVersion + ")"
                          : ""),
                    ),
                  ),
                ),
              ),
            ),
          )
        : ui.emptyState({
            title: "No CARE rules yet.",
            detail:
              "Define one through Claude (care_rules) and it appears here.",
          }),
    );
  }

  async function renderCareRule(ctx) {
    const [r, names] = await Promise.all([api.careRule(ctx.id), namesOf()]);
    if (!ctx.live()) return;
    const back = ui.link("← All rules", "#ws/rules", "ws-link");
    if (!r.ok) {
      ctx.paint(
        back,
        ui.emptyState({
          title: "This rule is not available.",
          detail: refusalText(r),
        }),
      );
      return;
    }
    const rule = r.rule;
    ctx.setTitle(rule.name);
    const def = rule.active || rule.latest;
    const [stateLabel, tone] = STATE[rule.state] || [rule.state, "neutral"];
    const threshold = h("input", {
      type: "number",
      class: "ws-input ws-input-sm",
      min: "0",
      max: "100",
      step: "0.5",
      value: rule.latest.threshold,
      aria: { label: "New threshold, per cent" },
    });
    const sim = h("div", { class: "ws-sim", aria: { live: "polite" } });
    const proposedDef = () => ({
      ...rule.latest,
      threshold: Number(threshold.value),
    });
    const editing =
      rule.state === "retired"
        ? h("p", { class: "ws-hint" }, "A retired rule stays retired.")
        : h(
            "div",
            null,
            ui.field(
              "Threshold (%)",
              threshold,
              "Now " +
                rule.latest.comparator +
                " " +
                rule.latest.threshold +
                "%.",
            ),
            h(
              "div",
              { class: "ws-btnrow" },
              ui.button(
                "Simulate",
                async () => {
                  sim.replaceChildren(ui.loading("Replaying…"));
                  const s = await api.simulateCareRule(proposedDef());
                  if (!s.ok) {
                    sim.replaceChildren(
                      h(
                        "p",
                        { class: "ws-hint" },
                        "Simulation not available: " + refusalText(s),
                      ),
                    );
                    return;
                  }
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
                          s.report.proposals +
                            " proposal" +
                            (s.report.proposals === 1 ? "" : "s") +
                            " from " +
                            ui.fmtDay(s.report.from) +
                            " to " +
                            ui.fmtDay(s.report.to) +
                            ".",
                        ),
                      ),
                    ),
                  );
                },
                { small: true },
              ),
              ui.button(
                "Preview new version",
                () =>
                  careRuleOp(
                    ctx,
                    {
                      op: "define",
                      ruleId: rule.ruleId,
                      definition: proposedDef(),
                    },
                    "Save a new version of " + rule.name + "?",
                    "Save version",
                  ),
                { small: true, primary: true },
              ),
              ui.button(
                "Retire",
                () =>
                  careRuleOp(
                    ctx,
                    { op: "retire", ruleId: rule.ruleId },
                    "Retire " + rule.name + "?",
                    "Retire",
                  ),
                { small: true, danger: true },
              ),
            ),
            sim,
          );
    const versions = h(
      "ol",
      { class: "ws-versions" },
      [...rule.versions]
        .sort((a, b) => b.version - a.version)
        .map((v) =>
          h(
            "li",
            null,
            h(
              "b",
              null,
              "v" +
                v.version +
                ": " +
                (v.op === "define"
                  ? "defined " +
                    v.definition.comparator +
                    " " +
                    v.definition.threshold +
                    "%"
                  : v.op === "apply"
                    ? "applied v" + v.applies
                    : "retired"),
            ),
            h(
              "span",
              { class: "ws-sub" },
              " · " +
                (names[v.by] || v.by) +
                " · " +
                ui.fmtTime(v.at, ctx.today),
            ),
            v.note ? h("p", { class: "ws-hint" }, v.note) : null,
            v.op === "define" &&
              rule.state !== "retired" &&
              v.version !== rule.activeVersion
              ? ui.button(
                  "Apply v" + v.version,
                  () =>
                    careRuleOp(
                      ctx,
                      { op: "apply", ruleId: rule.ruleId, version: v.version },
                      "Apply v" + v.version + " of " + rule.name + "?",
                      "Apply",
                    ),
                  { small: true },
                )
              : v.version === rule.activeVersion
                ? chip("Running", "green")
                : null,
          ),
        ),
    );
    ctx.paint(
      back,
      h(
        "section",
        { class: "ws-card", aria: { label: rule.name } },
        h(
          "div",
          { class: "ws-card-row" },
          h("h2", { class: "ws-card-h" }, rule.name),
          chip(stateLabel, tone),
        ),
        h(
          "dl",
          { class: "ws-dl" },
          h("dt", null, "Measure"),
          h("dd", null, def.measure),
          h("dt", null, "Condition"),
          h(
            "dd",
            null,
            def.comparator +
              " " +
              def.threshold +
              "% on at least " +
              def.minBase,
          ),
          h("dt", null, "Units"),
          h(
            "dd",
            null,
            def.units.length
              ? def.units.map((u) => ctx.units[u] || u).join(", ")
              : "Every unit",
          ),
          h("dt", null, "Raises"),
          h("dd", null, def.action.title),
        ),
      ),
      section(
        "ws-r-edit",
        "Change the threshold",
        "A new version is a draft; apply it to run it. Applying an older version is the roll back.",
        editing,
      ),
      section("ws-r-versions", "Versions", null, versions),
    );
  }

  async function namesOf() {
    const names = {};
    try {
      for (const p of await api.people()) names[p.userId] = p.name;
    } catch {
      /* ids stand in */
    }
    return names;
  }

  async function renderList(ctx) {
    const isLeader = !!ctx.me.isLeader;
    const isAdmin = !!ctx.me.isProcessAdmin;
    const [b, names] = await Promise.all([api.detectionRules(), namesOf()]);
    if (!ctx.live()) return;
    const care = isAdmin ? await careList(ctx) : null;
    if (!ctx.live()) return;
    ctx.paint(
      h(
        "p",
        { class: "ws-lede" },
        "The rules that propose actions, what they read, and who changed them. Every change is previewed first and kept as a version you can roll back.",
      ),
      isLeader ? runNow(ctx, names) : null,
      ...builtin(ctx, b, names, () => ctx.refresh()),
      care,
    );
  }

  ws.register("rules", {
    title: (r) => (r.id ? "Rule" : "Rules"),
    allow: (me) => !!(me.isLeader || me.isProcessAdmin),
    render: (ctx) => (ctx.id ? renderCareRule(ctx) : renderList(ctx)),
  });
})();
