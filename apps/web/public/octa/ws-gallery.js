/* global window */
/*
 * Component gallery (lane am-workspace): every part in ws-ui.js in each of its states, so later
 * waves (worklist, journeys, conversations) build from the same set. Prodigy admins only.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  function block(title, note, ...content) {
    const id = "ws-gal-" + title.toLowerCase().replace(/\W+/g, "-");
    return h(
      "section",
      { class: "ws-card ws-gal", aria: { labelledby: id } },
      h("h2", { class: "ws-card-h", id }, title),
      note ? h("p", { class: "ws-hint" }, note) : null,
      h("div", { class: "ws-gal-body" }, content),
    );
  }

  // --- am-journey-ui --- journey states from ws-journey.js's parts, on invented numbers (no patient data)
  function journeyStates(ctx) {
    const jp = ws.journeyParts;
    if (!jp) return null;
    const body = h("div", null, ui.loading());
    const journey = (o) => ({
      journeyId: "J-9001",
      name: "Gallery journey",
      status: "live",
      pausedFor: null,
      owner: "u-uh-ban",
      units: ["banjara"],
      version: 2,
      approvedBy: "u-mkt",
      approvedVersion: 2,
      stuck: { day: api.today(), count: 0 },
      ...o,
    });
    const rates = {
      messaged: 30,
      optedOut: 4,
      tried: 52,
      failed: 1,
      optOutPct: 13.3,
      failurePct: 1.9,
    };
    const group = (patients, replied, admitted) => ({
      patients,
      messaged: patients,
      replied,
      booked: 0,
      admitted,
      admittedPct: patients
        ? Math.round((admitted * 1000) / patients) / 10
        : null,
      optedOut: 0,
    });
    const flow = {
      start: "hello",
      nodes: [
        {
          id: "hello",
          kind: "message",
          label: "Hello from CARE Hospitals. Would you like help?",
          template: "care_hello",
          buttons: ["yes", "no"],
        },
        { id: "ask", kind: "choice", label: "48 h", hours: 48 },
        { id: "call", kind: "handoff", label: "Hand off to the SLM" },
        {
          id: "done",
          kind: "closure",
          label: "handed_off",
          outcome: "handed_off",
        },
        { id: "bye", kind: "closure", label: "declined", outcome: "declined" },
      ],
      edges: [
        { from: "hello", to: "ask", kind: "next" },
        { from: "ask", to: "call", kind: "button", label: "yes" },
        { from: "ask", to: "bye", kind: "button", label: "no" },
        { from: "ask", to: "bye", kind: "no_reply" },
        { from: "call", to: "done", kind: "next" },
      ],
    };
    void api
      .journeySettings()
      .catch(() => ({}))
      .then((lim) => {
        if (!ctx.live()) return;
        const minSends = lim[jp.KEYS.minSends];
        body.replaceChildren(
          h("h3", { class: "ws-flow-sub" }, "States"),
          h(
            "div",
            { class: "ws-chips" },
            ["draft", "approved", "live", "paused", "stopped"].map(
              jp.stateChip,
            ),
          ),
          h("h3", { class: "ws-flow-sub" }, "Empty"),
          jp.emptyList(),
          h("h3", { class: "ws-flow-sub" }, "Loading and error"),
          ui.loading("Loading journeys…"),
          ui.errorState("The journey engine did not answer."),
          h("h3", { class: "ws-flow-sub" }, "Paused by its owner"),
          ui.banner({
            tone: "amber",
            title: "Paused by its owner.",
            text: "Nothing is sent until it is resumed; 23 patients wait where they are.",
          }),
          h("h3", { class: "ws-flow-sub" }, "Auto-paused"),
          jp.autoPauseBanner(
            journey({ status: "paused", pausedFor: "auto_opt_out" }),
            rates,
            lim,
          ),
          h("h3", { class: "ws-flow-sub" }, "Rates against their limits"),
          h(
            "div",
            { class: "ws-chips" },
            jp.rateCell(
              rates.optOutPct,
              lim[jp.KEYS.optOut],
              rates.messaged,
              minSends,
              "Opt-out rate",
            ),
            jp.rateCell(2.5, lim[jp.KEYS.optOut], 8, minSends, "Opt-out rate"),
            jp.rateCell(
              null,
              lim[jp.KEYS.failure],
              0,
              minSends,
              "Failure rate",
            ),
          ),
          h("h3", { class: "ws-flow-sub" }, "Flow with a validation failure"),
          jp.renderFlow(flow, {
            launched: true,
            atStep: { ask: 12 },
            closures: { handed_off: 5, declined: 3 },
            failures: [
              {
                code: "template_not_approved",
                step: "hello",
                message:
                  "Message “hello” uses a template that is not approved.",
              },
            ],
          }),
          h(
            "h3",
            { class: "ws-flow-sub" },
            "Results: too few, then enough to compare",
          ),
          jp.resultsTable(
            {
              messaged: group(40, 9, 4),
              holdout: group(4, 0, 0),
              admittedPctDifference: 10,
            },
            lim,
          ),
          jp.resultsTable(
            {
              messaged: group(400, 90, 40),
              holdout: group(44, 0, 2),
              admittedPctDifference: 5.5,
            },
            lim,
          ),
        );
      });
    return block(
      "Journeys",
      "Journey parts and their states: empty, loading, error, paused, auto-paused, a failing step and small groups.",
      body,
    );
  }
  // --- end am-journey-ui ---

  async function render(ctx) {
    const list = await api.listActions({});
    const one = await api.getAction("A-1002");
    if (!ctx.live()) return;
    const t = list.today;
    const sample =
      list.actions.find((a) => a.actionId === "A-1010") || list.actions[0];
    const kids = list.actions.filter((a) =>
      ["A-1001", "A-1002", "A-1003", "A-1004", "A-1005", "A-1006"].includes(
        a.actionId,
      ),
    );
    const expanded = new Set(["A-1001", "A-1002"]);
    const treeHost = h("div");
    const drawTree = () =>
      treeHost.replaceChildren(
        ui.tree(kids, {
          names: list.names,
          units: ctx.units,
          today: t,
          expanded,
          onToggle: (id) => {
            if (expanded.has(id)) expanded.delete(id);
            else expanded.add(id);
            drawTree();
          },
        }),
      );
    drawTree();
    const save = [
      ui.saveState(h("span"), "saving"),
      ui.saveState(h("span"), "saved"),
      ui.saveState(h("span"), "error", { message: "the network dropped" }),
      ui.saveState(h("span"), "changed", {
        message: "Changed by Arjun Pillai just now.",
        onReload: () => ui.toast("Reload pressed"),
      }),
    ];
    ctx.paint(
      h(
        "p",
        { class: "ws-lede" },
        "Every workspace part and its states. Admins only. Data below is the mock's.",
      ),
      block(
        "Status chip",
        "Words carry the meaning; colour only repeats it.",
        h(
          "div",
          { class: "ws-chips" },
          Object.keys(ui.STATUS).map((s) => ui.statusChip(s)),
        ),
      ),
      block(
        "Date chip",
        "Relative to today, full date on hover. Overdue reads as words, not only red.",
        h(
          "div",
          { class: "ws-chips" },
          [-3, -1, 0, 1, 4, 12].map((n) =>
            ui.dateChip("due", api.addDays(t, n), t),
          ),
          ui.dateChip("due", api.addDays(t, -4), t, true),
          [0, 3, 15, -2].map((n) => ui.dateChip("check", api.addDays(t, n), t)),
        ),
      ),
      block(
        "Type tag and person",
        null,
        h(
          "div",
          { class: "ws-chips" },
          Object.keys(ui.TYPES).map((k) => ui.typeTag(k)),
          ui.personTag("Deepa Raman", "SLM"),
        ),
      ),
      block(
        "List row",
        "One line, one primary button. j/k move, a accepts, r rejects, x selects.",
        h(
          "ul",
          { class: "ws-rows" },
          ui.listRow(sample, {
            names: list.names,
            units: ctx.units,
            today: t,
            buttons: ws.ops.buttonsFor(sample, {
              order: ["accept", "reject"],
              small: true,
            }),
            select: { checked: false, onChange() {} },
          }),
        ),
      ),
      block(
        "Tree with roll-up",
        "Parents show how many children are done and off track.",
        treeHost,
      ),
      block(
        "Status columns",
        null,
        ui.columns(list.actions.slice(0, 10), {
          names: list.names,
          units: ctx.units,
          today: t,
        }),
      ),
      block(
        "Evidence panel",
        "Numbers open their Command Center page. Unknown reads Not available with a reason.",
        h(
          "div",
          { class: "ws-gal-2" },
          one.ok
            ? ui.evidencePanel(one.action, {
                measures: api.constants.MEASURES,
                dataDay: one.dataDay,
                unitLabel: "Banjara Hills",
                openView: () => ui.toast("Would open Command Center"),
              })
            : null,
          ui.evidencePanel(
            {
              ...sample,
              metric: { ...sample.metric, measured: null },
              unitKey: "malakpet",
            },
            {
              measures: api.constants.MEASURES,
              dataDay: {
                unitKey: "malakpet",
                day: api.addDays(t, -1),
                complete: false,
                reason: "the admission feed has no rows",
              },
              unitLabel: "Malakpet",
              openView: () => {},
            },
          ),
        ),
      ),
      block(
        "Thread and composer",
        "One thread per action: website, WhatsApp, email, Claude and system events. @ mentions people in the unit.",
        one.ok
          ? ui.thread(one.thread, {
              names: one.names,
              today: one.today,
              mentionable: one.mentionable,
            })
          : null,
        ui.composer({
          mentionable: one.ok ? one.mentionable : [],
          onSubmit: async () => true,
        }),
      ),
      block(
        "Empty, unknown, loading, error, banner",
        null,
        ui.emptyState({
          title: "Nothing waiting.",
          detail: "Next proposals: Tue 8 Dec after the 09:45 refresh.",
        }),
        h(
          "p",
          null,
          "Measured: ",
          ui.unknown("the 90-day window is not mature yet"),
        ),
        ui.loading(),
        ui.errorState("The server did not answer.", () =>
          ui.toast("Retry pressed"),
        ),
        ui.banner({
          tone: "amber",
          title: "Malakpet: incomplete data for Sun 6 Dec.",
          text: "No proposals were raised from that day.",
        }),
        ui.banner({
          tone: "green",
          title: "Landed.",
          text: "Measured 88.1% against a target of 85%.",
        }),
      ),
      // --- am-journey-ui ---
      journeyStates(ctx),
      // --- end am-journey-ui ---
      block(
        "Save state",
        "Every write shows one of these.",
        h("div", { class: "ws-chips ws-col-gap" }, save),
      ),
      block(
        "Dialogs and toasts",
        "Preview → confirm with warnings; reason picker; 10-second undo.",
        h(
          "div",
          { class: "ws-btnrow" },
          ui.button("Preview / confirm", () =>
            ui.confirmPreview({
              title: "Raise this action?",
              preview: {
                warnings: [
                  "Looks like an open action on the same thing: A-1002 Lift cardiology OP to IP at Banjara Hills.",
                ],
                proposed: sample,
              },
              body: ws.actionCard(sample, list.names, ctx.units),
              onConfirm: async () => ({ ok: true }),
            }),
          ),
          ui.button("Reason picker", () =>
            ui.reasonDialog({
              title: "Reject: " + sample.title,
              reasons: api.constants.REJECT_REASONS,
            }),
          ),
          ui.button("Undo toast", () =>
            ui.undoToast({
              text: "Accepted: " + sample.title,
              onCommit: () => ui.toast("Committed"),
              onUndo: () => {},
            }),
          ),
          ui.button("Command palette", () => ws.openPalette()),
          ui.button("Shortcuts", () => ui.shortcutsHelp()),
        ),
      ),
    );
  }

  ws.register("gallery", {
    title: "Components",
    allow: (me) => me.isAdmin,
    render,
  });
})();
