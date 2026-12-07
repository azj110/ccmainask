/* global window, document, crypto */
/*
 * Action workspace — patient journeys (lane am-journey-ui; docs/action-mcp/02-prd-phase-3.md).
 *
 *   #ws/journeys                      journeys by status, one primary button each (US-3.19 stuck count)
 *   #ws/journey/<id>                  the flow, controls, versions, hand-offs, monitoring prompts (US-3.21, 3.22, 3.25)
 *   #ws/journey/<id>/approve          the marketing approver's page: preview, consent, confirm (US-3.8, 3.9)
 *   #ws/journey/<id>/results          messaged against the holdout (US-3.23)
 *   #ws/conversation/<patientRef>     one patient's messages by ref, both directions (US-3.24)
 *
 * Reads and writes go through OCTA_WS_API (the engine's routes); every write previews, then confirms with the
 * preview's token. Thresholds come from the engine's settings, never from this file. Patients appear only as
 * refs: no name, no number. Built with ws-ui.js parts (no innerHTML).
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  // ---- who and what (the engine's role lists: action/journeys/engine/tools.ts) -------------------------
  const JOURNEY_ROLES = [
    "group-ceo",
    "cluster-head",
    "review-owner",
    "unit-head",
    "prodigy-admin",
    "marketing",
    "analyst",
  ];
  const CONVERSATION_ROLES = ["unit-head", "slm", "analyst"];
  // --- am-journey-gaps --- clinical reviewers read journeys to review their wording (Flow 3.6)
  const REVIEW_ROLES = ["clinical-lead", "medical-director"];
  const isReviewer = (me) => REVIEW_ROLES.includes(me?.role);
  /** Who records an opt-out a patient gave on a call (journeys/optout.ts CALL_OPT_OUT_ROLES). */
  const mayRecordOptOut = (me) => ["slm", "unit-head"].includes(me?.role);
  // --- end am-journey-gaps ---
  const canSee = (me) => JOURNEY_ROLES.includes(me?.role) || isReviewer(me);
  const canRead = (me) => CONVERSATION_ROLES.includes(me?.role);
  const isApprover = (me) => me?.role === "marketing";
  const mayAct = (me, j) =>
    !!me &&
    (j.owner === me.userId || j.approvedBy === me.userId || me.isProcessAdmin);

  /** Setting keys the pages read (values come from GET /settings). */
  const KEYS = {
    optOut: "journeys.auto_pause_opt_out_pct",
    failure: "journeys.auto_pause_failure_pct",
    minSends: "journeys.auto_pause_min_sends",
    handoffDue: "journeys.handoff_due_hours",
    minGroup: "journeys.results_min_group",
  };

  // ---- words -----------------------------------------------------------------------------------------------
  const STATES = {
    draft: ["Draft", "neutral"],
    approved: ["Approved", "blue"],
    live: ["Live", "green"],
    paused: ["Paused", "amber"],
    stopped: ["Stopped", "grey"],
  };
  const ORDER = ["draft", "approved", "live", "paused", "stopped"];
  const SECTION_HELP = {
    draft:
      "Being built and tested. Marketing approves each journey before it can launch.",
    approved: "Approved and ready. The owner launches it.",
    live: "Sending now. Opt-out and failure rates are checked against their limits.",
    paused: "Nothing is sent until someone resumes it.",
    stopped: "Closed. Every patient in it has an ending.",
  };
  const PAUSED_FOR = {
    owner: "Paused by its owner.",
    auto_opt_out: "Paused automatically: the opt-out rate passed its limit.",
    auto_failure: "Paused automatically: the failure rate passed its limit.",
    awaiting_approval: "Paused until marketing approves the new version.",
  };
  const KINDS = {
    message: "Message",
    wait: "Wait",
    choice: "Reply choice",
    handoff: "Hand-off",
    closure: "Ending",
  };
  const CLOSURES = {
    completed: "Completed",
    booked: "Booked",
    declined: "Declined",
    unreachable: "Unreachable",
    handed_off: "Handed off",
    already_treated: "Already treated",
    admitted: "Admitted",
    opted_out: "Opted out",
    stopped: "Stopped",
    send_failed: "Send failed",
    expired: "Expired",
  };
  const INTENTS = {
    wants_call: "wants a call",
    cost_question: "cost question",
    already_treated: "already treated",
    stop: "stop",
    other: "other",
    emergency: "emergency words",
  };
  const OPS = {
    test: "Run test",
    approve: "Approve",
    launch: "Launch",
    pause: "Pause",
    resume: "Resume",
    edit: "Save new version",
    stop: "Stop journey",
    review: "Confirm the review", // am-journey-gaps
  };
  const DONE = {
    test: "Test run started",
    approve: "Approved",
    launch: "Launched",
    pause: "Paused",
    resume: "Resumed",
    edit: "New version saved",
    stop: "Stopped",
    review: "Wording reviewed", // am-journey-gaps
  };

  const stateOf = (j) =>
    j.status === "draft" &&
    j.approvedVersion != null &&
    j.approvedVersion === j.version
      ? "approved"
      : j.status;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const pct = (v) => (num(v) == null ? null : Math.round(v * 10) / 10 + "%");
  const plural = (n, one, many) =>
    n + " " + (n === 1 ? one : many || one + "s");
  const shortRef = (r) => String(r).slice(0, 6) + "…" + String(r).slice(-4);
  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "j-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const unitLabel = (ctx, keys) =>
    (keys || []).map((k) => ctx.units?.[k] || k).join(", ");
  const nameOf = (names, id) => names[id] || id || "Unknown";

  /** A table in a keyboard-reachable scroll box, so a wide table scrolls on a phone (WCAG 2.1.1). */
  function tbl(attrs, ...kids) {
    const caption = kids.find((k) => k?.tagName === "CAPTION");
    return h(
      "div",
      {
        class: "ws-jscroll",
        tabindex: "0",
        role: "region",
        aria: { label: caption?.textContent || "Table" },
      },
      h("table", attrs, ...kids),
    );
  }
  function stateChip(state) {
    const [label, tone] = STATES[state] || [state, "neutral"];
    return h(
      "span",
      { class: "ws-chip ws-status ws-tone-" + tone, data: { status: state } },
      tone === "green" ? ui.icon("check") : null,
      label,
    );
  }
  function chip(text, tone = "neutral", title) {
    return h("span", { class: "ws-chip ws-tone-" + tone, title }, text);
  }
  function section(title, help, ...content) {
    const id = "ws-j-" + title.toLowerCase().replace(/\W+/g, "-");
    return h(
      "section",
      { class: "ws-sec", aria: { labelledby: id } },
      h(
        "div",
        { class: "ws-sec-head" },
        h("h2", { id }, title),
        help ? h("p", { class: "ws-sec-help" }, help) : null,
      ),
      content,
    );
  }
  function facts(pairs) {
    return h(
      "dl",
      { class: "ws-facts" },
      pairs
        .filter(Boolean)
        .map(([dt, dd]) =>
          h("div", null, h("dt", null, dt), h("dd", null, dd)),
        ),
    );
  }

  // ---- reads shared by the pages --------------------------------------------------------------------------
  async function limits() {
    try {
      return await api.journeySettings();
    } catch {
      return {};
    }
  }
  async function peopleNames() {
    try {
      const list = await api.people();
      return Object.fromEntries((list || []).map((p) => [p.userId, p.name]));
    } catch {
      return {};
    }
  }
  /** A refusal ({ ok: false, message }) as an honest page state. */
  function refused(r, title = "This journey could not be shown.") {
    return ui.emptyState({
      title,
      detail: r?.message || "Not available.",
      action: ui.link("All journeys", "#ws/journeys", "ws-btn"),
    });
  }

  /**
   * A rate against its limit from the settings. Unknown is "Not available", never 0; a rate is only judged
   * once the engine's minimum number of sends is reached (the same floor auto-pause uses).
   */
  function rateCell(value, limit, tried, minSends, what) {
    if (num(tried) === 0 || num(value) == null)
      return ui.unknown("no messages sent yet");
    const over = num(limit) != null && value > limit;
    const early =
      num(minSends) != null && num(tried) != null && tried < minSends;
    return h(
      "span",
      { class: "ws-jrate" },
      chip(
        pct(value) +
          (num(limit) != null ? " of " + limit + "% limit" : "") +
          (over ? ", over" : ""),
        over ? "red" : "neutral",
        what,
      ),
      num(limit) == null ? ui.unknown("limit not set") : null,
      early
        ? h(
            "span",
            { class: "ws-sub" },
            " judged after " + minSends + " sends (" + tried + " so far)",
          )
        : null,
    );
  }
  function stuckCell(j) {
    if (!j.stuck) return ui.unknown("the daily check has not run for it");
    return chip(
      plural(j.stuck.count, "patient") + " stuck",
      j.stuck.count ? "amber" : "neutral",
      "Daily check of " + ui.fmtDay(j.stuck.day),
    );
  }

  // ---- preview, then confirm (every journey write) -----------------------------------------------------------
  function effect(op, r, counts) {
    const open = num(counts?.open);
    const n = open == null ? "the patients" : plural(open, "patient");
    switch (op) {
      case "pause":
        return "Pauses " + n + ": nothing is sent to them until it is resumed.";
      case "resume":
        return "Resumes " + n + " from the step each one is on.";
      case "stop":
        return (
          "Stops " +
          n +
          ": each is closed with the ending “stopped” and gets nothing more."
        );
      case "launch":
        return (
          "Enrols " +
          plural(num(r.proposed?.audienceSize) ?? 0, "patient") +
          " now, with the holdout share from the settings left unmessaged."
        );
      case "review": // am-journey-gaps
        return "Records your clinical review of this wording for this cohort, once. Marketing can then approve it.";
      case "test":
        return "Sends every step to the registered test numbers only, with the waits shortened.";
      case "edit":
        return (
          "Makes version " +
          r.proposed?.version +
          ". It applies to patients who have not reached a changed step."
        );
      default:
        return null;
    }
  }
  function refusalDialog(op, j, r) {
    const failures = r.failures || r.issues || [];
    ui.openDialog({
      title: (OPS[op] || op) + ": not possible now",
      describe: j.name,
      body: h(
        "div",
        null,
        h("p", { class: "ws-prose" }, r.message || "Refused."),
        failures.length
          ? h(
              "ul",
              { class: "ws-jfails" },
              failures.map((f) =>
                h(
                  "li",
                  null,
                  f.step ? h("b", null, "Step " + f.step + ": ") : null,
                  f.message || f.path || String(f),
                ),
              ),
            )
          : null,
      ),
      actions: [{ label: "Close", primary: true, run: () => true }],
    });
  }
  /** Preview an operation, show its effect, confirm. Resolves the confirm result or null. */
  async function runOp(ctx, j, op, { counts, spec, consent, body } = {}) {
    const r = await api.previewJourney(j.journeyId, op, { spec, consent });
    if (!ctx.live()) return null;
    if (!r?.ok) {
      refusalDialog(op, j, r || {});
      return null;
    }
    const key = newKey();
    const line = effect(op, r, counts);
    const saved = await ui.confirmPreview({
      title: OPS[op] + ": " + j.name + "?",
      preview: r,
      body: h(
        "div",
        null,
        line ? h("p", { class: "ws-jeffect" }, line) : null,
        body ? body(r) : null,
      ),
      confirmLabel: OPS[op],
      onConfirm: () => api.confirm({ token: r.token, idempotencyKey: key }),
    });
    if (saved?.ok) {
      ui.toast(DONE[op] + ": " + j.name, "green");
      ctx.refresh();
    }
    return saved;
  }

  // --- am-journey-gaps --- the clinical review: what the reviewer confirms, then preview and confirm
  function reviewOp(ctx, s) {
    return runOp(ctx, s.journey, "review", {
      counts: s.counts,
      body: (r) => {
        const f = r.proposed || {};
        return h(
          "div",
          null,
          facts([
            [
              "Cohort",
              unitLabel(ctx, f.units || []) +
                " · " +
                (f.specialties || []).join(", "),
            ],
          ]),
          simpleTable(
            "Wording to review",
            ["Step and language", "Wording", "Template", "Buttons"],
            wordingRows(f.messages || []),
          ),
        );
      },
    });
  }
  // --- end am-journey-gaps ---

  // ---- journeys list ------------------------------------------------------------------------------------------
  function primaryFor(ctx, j, row) {
    const st = stateOf(j);
    const go = (label, href) =>
      ui.link(label, href, "ws-btn ws-btn-sm ws-btn-primary");
    if (st === "approved" && mayAct(ctx.me, j))
      return ui.button(
        "Launch",
        () => runOp(ctx, j, "launch", { counts: row.counts }),
        { primary: true, small: true },
      );
    if (st === "draft" && isApprover(ctx.me))
      return go(
        "Review for approval",
        "#ws/journey/" + j.journeyId + "/approve",
      );
    if (st === "paused" && j.pausedFor === "owner" && mayAct(ctx.me, j))
      return ui.button(
        "Resume",
        () => runOp(ctx, j, "resume", { counts: row.counts }),
        { primary: true, small: true },
      );
    if (st === "stopped")
      return go("Results", "#ws/journey/" + j.journeyId + "/results");
    return go(
      st === "paused" ? "Review" : "Open",
      "#ws/journey/" + j.journeyId,
    );
  }
  function listRow(ctx, j, names, lim) {
    const row = { counts: null };
    const slots = {
      audience: h("dd", null, ui.loading("…")),
      open: h("dd", null, ui.loading("…")),
      optOut: h("dd", null, ui.loading("…")),
      failure: h("dd", null, ui.loading("…")),
    };
    const launched = j.status !== "draft";
    const fill = async () => {
      if (!launched) {
        slots.audience.replaceChildren(ui.unknown("counted at approval"));
        slots.open.replaceChildren(
          h("span", { class: "ws-sub" }, "Not launched"),
        );
        slots.optOut.replaceChildren(
          h("span", { class: "ws-sub" }, "Not launched"),
        );
        slots.failure.replaceChildren(
          h("span", { class: "ws-sub" }, "Not launched"),
        );
        return;
      }
      // am-journey-gaps (C-J1): the list row carries its counts and rates; older servers need two reads
      const [s, res] =
        j.counts && j.rates
          ? [
              { ok: true, counts: j.counts },
              { ok: true, rates: j.rates },
            ]
          : await Promise.all([
              api.journey(j.journeyId).catch(() => null),
              api.journeyResults(j.journeyId).catch(() => null),
            ]);
      if (!ctx.live()) return;
      if (s?.ok) {
        row.counts = s.counts;
        slots.audience.replaceChildren(
          plural(s.counts.messaged + s.counts.holdout, "patient") +
            " (" +
            s.counts.holdout +
            " held out)",
        );
        slots.open.replaceChildren(String(s.counts.open));
      } else {
        slots.audience.replaceChildren(ui.unknown(s?.message));
        slots.open.replaceChildren(ui.unknown(s?.message));
      }
      const rt = res?.ok ? res.rates : null;
      slots.optOut.replaceChildren(
        rt
          ? rateCell(
              rt.optOutPct,
              lim[KEYS.optOut],
              rt.messaged,
              lim[KEYS.minSends],
              "Opt-out rate",
            )
          : ui.unknown(res?.message),
      );
      slots.failure.replaceChildren(
        rt
          ? rateCell(
              rt.failurePct,
              lim[KEYS.failure],
              rt.tried,
              lim[KEYS.minSends],
              "Failure rate",
            )
          : ui.unknown(res?.message),
      );
    };
    void fill();
    const el = h(
      "li",
      {
        class: "ws-row ws-jrow",
        tabindex: "0",
        data: { wsRow: j.journeyId },
      },
      h(
        "div",
        { class: "ws-row-main" },
        h(
          "div",
          { class: "ws-row-title" },
          h(
            "a",
            { href: "#ws/journey/" + j.journeyId, class: "ws-row-link" },
            j.name,
          ),
          stateChip(stateOf(j)),
          j.pausedFor && j.pausedFor.startsWith("auto_")
            ? chip("Auto-paused", "red")
            : null,
        ),
        h(
          "div",
          { class: "ws-row-meta" },
          h("span", { class: "ws-sub" }, j.journeyId + " · v" + j.version),
          ui.personTag(nameOf(names, j.owner), "owner"),
          chip(unitLabel(ctx, j.units)),
        ),
        h(
          "dl",
          { class: "ws-jfacts" },
          h("div", null, h("dt", null, "Audience"), slots.audience),
          h("div", null, h("dt", null, "Live patients"), slots.open),
          h("div", null, h("dt", null, "Opt-out"), slots.optOut),
          h("div", null, h("dt", null, "Failures"), slots.failure),
          h("div", null, h("dt", null, "Stuck"), h("dd", null, stuckCell(j))),
        ),
      ),
      h("div", { class: "ws-row-actions" }, primaryFor(ctx, j, row)),
    );
    return el;
  }
  function emptyList() {
    return ui.emptyState({
      title: "No journeys in your units yet.",
      detail:
        "A Unit Head drafts one in Claude; it appears here for its test, marketing's approval and launch.",
    });
  }
  // --- am-journey-gaps --- start from a ready-made journey (playbook F5-F11), drafted for one unit
  const AUTHOR_ROLES = [
    "group-ceo",
    "cluster-head",
    "review-owner",
    "unit-head",
    "prodigy-admin",
  ];
  const mayDraft = (me) => AUTHOR_ROLES.includes(me?.role);
  async function libraryDialog(ctx) {
    const t = await api
      .journeyTemplates()
      .catch((e) => ({ ok: false, message: e?.message }));
    if (!ctx.live()) return;
    const items = t?.library || [];
    if (!items.length) {
      ui.toast(
        t?.message || "The ready-made journeys are not available.",
        "red",
      );
      return;
    }
    const units = (ctx.me?.unitKeys || []).filter((k) => k !== "all");
    const unitKeys = units.length ? units : Object.keys(ctx.units || {});
    const pick = h(
      "select",
      { class: "ws-input" },
      items.map((x) =>
        h(
          "option",
          { value: x.id, disabled: x.available ? null : true },
          x.playbook +
            " · " +
            x.title +
            (x.available ? "" : " (not available)"),
        ),
      ),
    );
    const unit = h(
      "select",
      { class: "ws-input" },
      unitKeys.map((k) => h("option", { value: k }, ctx.units?.[k] || k)),
    );
    const label = h("input", { class: "ws-input", maxlength: "60" });
    const date = h("input", { class: "ws-input", type: "date" });
    const specs = h("input", {
      class: "ws-input",
      maxlength: "300",
      placeholder: "Cardiology, Ortho",
    });
    const about = h("div", { class: "ws-hint", aria: { live: "polite" } });
    const fPick = ui.field("Ready-made journey", pick);
    const fUnit = ui.field("Unit", unit);
    const fLabel = ui.field(
      "Unit name in the message",
      label,
      "Fills {{unit}} in the templates, as patients know the hospital.",
    );
    const fDate = ui.field("Date", date, "Fills {{date}} in the templates.");
    const fSpecs = ui.field(
      "Specialties",
      specs,
      "The cohort, comma separated. A clinical lead reviews the wording once before approval.",
    );
    const first = items.find((x) => x.available);
    if (first) pick.value = first.id;
    const sync = () => {
      const x = items.find((i) => i.id === pick.value) || {};
      label.value = label.dataset.touched
        ? label.value
        : ctx.units?.[unit.value] || unit.value;
      fDate.hidden = !(x.needs || []).includes("date");
      fSpecs.hidden = !(x.needs || []).includes("specialties");
      about.replaceChildren(
        h("p", null, h("b", null, x.when || "")),
        h("p", null, x.who || ""),
        ...(x.templates || []).map((tp) =>
          h(
            "p",
            null,
            chip(
              tp.name,
              tp.sendable
                ? "green"
                : tp.sendable === false
                  ? "amber"
                  : "neutral",
            ),
            " ",
            tp.status == null
              ? ui.unknown("templates store not read")
              : tp.sendable
                ? "approved"
                : "cannot be sent now (" + tp.status.replace(/_/g, " ") + ")",
          ),
        ),
        ...(x.notes || []).map((n) => h("p", null, n)),
      );
    };
    label.addEventListener("input", () => (label.dataset.touched = "1"));
    pick.addEventListener("change", sync);
    unit.addEventListener("change", sync);
    sync();
    ui.openDialog({
      title: "Start from a ready-made journey",
      describe:
        "Makes a draft in your unit from the playbook. You then test it, a clinical lead reviews a clinical cohort, and marketing approves it.",
      wide: true,
      body: h("div", null, fPick, about, fUnit, fLabel, fDate, fSpecs),
      actions: [
        { label: "Cancel", run: () => true },
        {
          label: "Make the draft",
          primary: true,
          run: async ({ close, message }) => {
            const x = items.find((i) => i.id === pick.value);
            const body = {
              id: pick.value,
              unit: unit.value,
              unitLabel: label.value.trim(),
            };
            if ((x?.needs || []).includes("date")) {
              if (!date.value) {
                fDate.setError("Pick the date.");
                date.focus();
                return false;
              }
              body.date = date.value;
            }
            if ((x?.needs || []).includes("specialties")) {
              const list = specs.value
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean);
              if (!list.length) {
                fSpecs.setError("Name at least one specialty.");
                specs.focus();
                return false;
              }
              body.specialties = list;
            }
            if (body.unitLabel.length < 2) {
              fLabel.setError("Give the unit's name.");
              label.focus();
              return false;
            }
            const r = await api.draftFromLibrary(body);
            if (!r?.ok) {
              message.textContent = r?.message || "The draft was not made.";
              return false;
            }
            close();
            ui.toast("Draft made: " + (r.name || r.journeyId), "green");
            ws.go("journey", r.journeyId);
            return false;
          },
        },
      ],
    });
  }
  // --- end am-journey-gaps ---
  async function renderList(ctx) {
    const [list, lim, names] = await Promise.all([
      api.journeys(),
      limits(),
      peopleNames(),
    ]);
    if (!ctx.live()) return;
    if (!list?.journeys)
      return ctx.paint(refused(list, "Journeys are not available."));
    const by = Object.fromEntries(ORDER.map((s) => [s, []]));
    for (const j of list.journeys)
      (by[stateOf(j)] || (by[j.status] = [])).push(j);
    const tiles = h(
      "div",
      { class: "ws-tiles ws-jtiles" },
      ORDER.map((s) =>
        h(
          "div",
          { class: "ws-tile" + (by[s].length ? " has-items" : "") },
          h("span", { class: "ws-tile-n" }, String(by[s].length)),
          h("span", { class: "ws-tile-t" }, STATES[s][0]),
        ),
      ),
    );
    const limitsNote =
      num(lim[KEYS.optOut]) != null && num(lim[KEYS.failure]) != null
        ? "Auto-pause limits from the settings: opt-outs " +
          lim[KEYS.optOut] +
          "%, failures " +
          lim[KEYS.failure] +
          "%, judged after " +
          lim[KEYS.minSends] +
          " sends."
        : null;
    // --- am-journey-gaps --- the ready-made journeys and the templates page
    const gapBar = h(
      "div",
      { class: "ws-actionbar" },
      mayDraft(ctx.me)
        ? ui.button(
            "Start from a ready-made journey",
            () => libraryDialog(ctx),
            {
              primary: true,
              data: { wsOp: "library" },
            },
          )
        : null,
      ui.link("Patient templates", "#ws/journey-templates", "ws-btn"),
    );
    // --- end am-journey-gaps ---
    ctx.paint(
      limitsNote ? h("p", { class: "ws-lede" }, limitsNote) : null,
      gapBar,
      tiles,
      list.journeys.length
        ? ORDER.filter((s) => by[s].length).map((s) =>
            section(
              STATES[s][0] + " (" + by[s].length + ")",
              SECTION_HELP[s],
              h(
                "ul",
                { class: "ws-rows" },
                by[s].map((j) => listRow(ctx, j, names, lim)),
              ),
            ),
          )
        : emptyList(),
    );
  }

  // ---- the flow -------------------------------------------------------------------------------------------------
  function edgeText(edge, from) {
    if (edge.kind === "button") return "If they tap “" + edge.label + "”";
    if (edge.kind === "no_reply")
      return from?.kind === "choice"
        ? "No tap in " + from.hours + " h"
        : "After " + (from?.hours ?? "the wait") + " h with no reply";
    if (edge.kind === "intent")
      return (
        "A free-text reply sorted as " + (INTENTS[edge.label] || edge.label)
      );
    return "Then";
  }
  /**
   * The flow as a nested list from the start step: one card per step with its kind, wording or timing, the
   * template marker, live counts and validation failures; each branch is labelled by its button or "no
   * reply". A step reached twice is drawn once and linked the second time.
   */
  function renderFlow(flow, info = {}) {
    const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
    const out = new Map();
    for (const e of flow.edges)
      if (e.from !== "reply") out.set(e.from, [...(out.get(e.from) || []), e]);
    const failures = new Map();
    for (const f of info.failures || [])
      failures.set(f.step || "", [...(failures.get(f.step || "") || []), f]);
    const drawn = new Set();
    const launched = !!info.launched;

    function card(n) {
      const here = num(info.atStep?.[n.id]) ?? 0;
      const ended =
        n.kind === "closure" ? (num(info.closures?.[n.outcome]) ?? 0) : null;
      const fails = failures.get(n.id) || [];
      return h(
        "div",
        {
          class:
            "ws-flow-node ws-flow-" +
            n.kind +
            (fails.length ? " has-fail" : ""),
          id: "ws-flow-" + n.id,
          tabindex: "-1",
        },
        h(
          "div",
          { class: "ws-flow-head" },
          h("span", { class: "ws-flow-kind" }, KINDS[n.kind] || n.kind),
          h("code", { class: "ws-flow-id" }, n.id),
          launched && n.kind !== "closure"
            ? chip(plural(here, "patient") + " here", here ? "blue" : "neutral")
            : null,
          launched && ended != null
            ? chip(
                plural(ended, "patient") +
                  " ended " +
                  (CLOSURES[n.outcome] || n.outcome).toLowerCase(),
                "neutral",
              )
            : null,
        ),
        h(
          "p",
          { class: "ws-flow-label" },
          n.kind === "closure"
            ? "Ends as " + (CLOSURES[n.outcome] || n.outcome)
            : n.kind === "wait"
              ? "Waits " + n.hours + " h for a reply"
              : n.kind === "choice"
                ? "Waits " + n.hours + " h for a tap"
                : n.label,
        ),
        n.kind === "message"
          ? h(
              "p",
              { class: "ws-flow-tpl" },
              n.template
                ? chip("Template: " + n.template, "blue")
                : chip("Free text: only inside the reply window", "neutral"),
              n.buttons?.length
                ? h(
                    "span",
                    { class: "ws-sub" },
                    " Buttons: " + n.buttons.join(", "),
                  )
                : null,
            )
          : null,
        fails.length
          ? h(
              "ul",
              {
                class: "ws-jfails",
                aria: { label: "Validation problems on " + n.id },
              },
              fails.map((f) =>
                h(
                  "li",
                  null,
                  ui.icon("alert"),
                  f.message,
                  f.phrase ? h("q", null, f.phrase) : null,
                ),
              ),
            )
          : null,
      );
    }
    function item(id, edge, from) {
      const li = h("li", { class: "ws-flow-item" });
      if (edge)
        li.append(h("p", { class: "ws-flow-edge" }, edgeText(edge, from)));
      const n = nodes.get(id);
      if (!n) {
        li.append(
          h(
            "p",
            { class: "ws-flow-missing" },
            ui.icon("alert"),
            "Step “" + id + "” is not defined.",
          ),
        );
        return li;
      }
      if (drawn.has(id)) {
        li.append(
          h(
            "button",
            {
              type: "button",
              class: "ws-linkbtn ws-flow-ref",
              onclick: () => {
                const el = document.getElementById("ws-flow-" + id);
                el?.scrollIntoView?.({ block: "center" });
                el?.focus();
              },
            },
            "Goes to step " + id + " (drawn above)",
          ),
        );
        return li;
      }
      drawn.add(id);
      li.append(card(n));
      const kids = out.get(id) || [];
      if (kids.length)
        li.append(
          h(
            "ul",
            { class: "ws-flow-kids" },
            kids.map((e) => item(e.to, e, n)),
          ),
        );
      return li;
    }
    const tree = h(
      "ul",
      { class: "ws-flow", aria: { label: "Journey flow from the start step" } },
      item(flow.start),
    );
    const orphans = flow.nodes.filter((n) => !drawn.has(n.id));
    const intents = flow.edges.filter((e) => e.kind === "intent");
    const general = failures.get("") || [];
    return h(
      "div",
      { class: "ws-flow-wrap" },
      general.length
        ? h(
            "ul",
            { class: "ws-jfails" },
            general.map((f) => h("li", null, ui.icon("alert"), f.message)),
          )
        : null,
      tree,
      intents.length
        ? h(
            "div",
            { class: "ws-flow-intents" },
            h("h3", { class: "ws-flow-sub" }, "Free-text replies"),
            h(
              "ul",
              null,
              intents.map((e) =>
                h("li", null, edgeText(e) + " → step " + e.to),
              ),
            ),
          )
        : null,
      orphans.length
        ? h(
            "div",
            { class: "ws-flow-intents" },
            h("h3", { class: "ws-flow-sub" }, "Not reached from the start"),
            h(
              "ul",
              { class: "ws-flow" },
              orphans.map((n) => h("li", { class: "ws-flow-item" }, card(n))),
            ),
          )
        : null,
    );
  }

  // --- am-journey-gaps --- the flow as a diagram: boxes in layers from the start step, arrows between them
  const SVG_NS = "http://www.w3.org/2000/svg";
  function svg(tag, attrs, ...kids) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {}))
      if (v != null) el.setAttribute(k, String(v));
    for (const k of kids.flat())
      if (k != null)
        el.append(typeof k === "string" ? document.createTextNode(k) : k);
    return el;
  }
  const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
  /** Layers by shortest distance from the start; unreached steps go in a last layer. */
  function layersOf(flow) {
    const depth = new Map([[flow.start, 0]]);
    const queue = [flow.start];
    while (queue.length) {
      const id = queue.shift();
      for (const e of flow.edges)
        if (e.from === id && !depth.has(e.to)) {
          depth.set(e.to, depth.get(id) + 1);
          queue.push(e.to);
        }
    }
    const last = Math.max(0, ...depth.values()) + 1;
    const layers = [];
    for (const n of flow.nodes) {
      const d = depth.has(n.id) ? depth.get(n.id) : last;
      (layers[d] = layers[d] || []).push(n);
    }
    return layers.filter(Boolean);
  }
  function renderDiagram(flow, info = {}) {
    const W = 168;
    const H = 64;
    const GX = 28;
    const GY = 56;
    const layers = layersOf(flow);
    const cols = Math.max(1, ...layers.map((l) => l.length));
    const width = cols * W + (cols + 1) * GX;
    const height = layers.length * H + (layers.length + 1) * GY;
    const pos = new Map();
    layers.forEach((layer, r) => {
      const offset = (width - (layer.length * W + (layer.length - 1) * GX)) / 2;
      layer.forEach((n, c) =>
        pos.set(n.id, { x: offset + c * (W + GX), y: GY + r * (H + GY), r }),
      );
    });
    const failing = new Set((info.failures || []).map((f) => f.step));
    const edges = flow.edges.filter(
      (e) => e.from !== "reply" && pos.has(e.from) && pos.has(e.to),
    );
    const lines = edges.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      const x1 = a.x + W / 2;
      const y1 = a.y + H;
      const x2 = b.x + W / 2;
      const y2 = b.y;
      const back = b.r <= a.r;
      const d = back
        ? "M" +
          (a.x + W) +
          " " +
          (a.y + H / 2) +
          " C" +
          (a.x + W + GX * 1.5) +
          " " +
          (a.y + H / 2) +
          "," +
          (b.x + W + GX * 1.5) +
          " " +
          (b.y + H / 2) +
          "," +
          (b.x + W) +
          " " +
          (b.y + H / 2)
        : "M" +
          x1 +
          " " +
          y1 +
          " C" +
          x1 +
          " " +
          (y1 + GY / 2) +
          "," +
          x2 +
          " " +
          (y2 - GY / 2) +
          "," +
          x2 +
          " " +
          y2;
      const label =
        e.kind === "button"
          ? e.label
          : e.kind === "no_reply"
            ? "no reply"
            : e.kind === "intent"
              ? INTENTS[e.label] || e.label
              : "";
      const lx = back ? a.x + W + GX : (x1 + x2) / 2;
      const ly = back ? (a.y + b.y + H) / 2 : (y1 + y2) / 2;
      return svg(
        "g",
        { class: "ws-dia-edge ws-dia-" + e.kind },
        svg("path", { d, "marker-end": "url(#ws-dia-arrow)" }),
        label
          ? svg(
              "text",
              { x: lx, y: ly, "text-anchor": "middle", class: "ws-dia-elabel" },
              clip(label, 18),
            )
          : null,
      );
    });
    const boxes = flow.nodes
      .filter((n) => pos.has(n.id))
      .map((n) => {
        const p = pos.get(n.id);
        const here = num(info.atStep?.[n.id]) ?? 0;
        const text =
          n.kind === "closure"
            ? "Ends: " + (CLOSURES[n.outcome] || n.outcome)
            : n.kind === "wait" || n.kind === "choice"
              ? "Waits " + n.hours + " h"
              : n.label || "";
        return svg(
          "g",
          {
            class:
              "ws-dia-node ws-dia-" +
              n.kind +
              (failing.has(n.id) ? " has-fail" : ""),
            transform: "translate(" + p.x + "," + p.y + ")",
          },
          svg(
            "title",
            null,
            (KINDS[n.kind] || n.kind) + " " + n.id + ": " + text,
          ),
          svg("rect", { width: W, height: H, rx: 8 }),
          svg(
            "text",
            { x: 10, y: 20, class: "ws-dia-kind" },
            (KINDS[n.kind] || n.kind) + " · " + clip(n.id, 14),
          ),
          svg("text", { x: 10, y: 40, class: "ws-dia-text" }, clip(text, 24)),
          info.launched && n.kind !== "closure"
            ? svg(
                "text",
                { x: 10, y: 56, class: "ws-dia-count" },
                plural(here, "patient") + " here",
              )
            : n.kind === "message" && n.template
              ? svg("text", { x: 10, y: 56, class: "ws-dia-count" }, "Template")
              : null,
        );
      });
    const steps = flow.nodes.length;
    return h(
      "div",
      { class: "ws-dia-wrap" },
      svg(
        "svg",
        {
          class: "ws-dia",
          viewBox: "0 0 " + (width + GX * 2) + " " + height,
          width: width + GX * 2,
          role: "img",
          "aria-label":
            "Diagram of the journey: " +
            plural(steps, "step") +
            " in " +
            plural(layers.length, "row") +
            ". The list view has the same steps as text.",
        },
        svg(
          "defs",
          null,
          svg(
            "marker",
            {
              id: "ws-dia-arrow",
              viewBox: "0 0 10 10",
              refX: 9,
              refY: 5,
              markerWidth: 7,
              markerHeight: 7,
              orient: "auto-start-reverse",
            },
            svg("path", { d: "M0 0 L10 5 L0 10 z", class: "ws-dia-head" }),
          ),
        ),
        lines,
        boxes,
      ),
    );
  }
  const VIEW_KEY = "octa.ws.journeyFlowView";
  /** The list (the accessible default) and the diagram, with a toggle remembered on this device. */
  function flowViews(flow, info = {}) {
    let view = "list";
    try {
      view =
        window.localStorage.getItem(VIEW_KEY) === "diagram"
          ? "diagram"
          : "list";
    } catch {
      view = "list";
    }
    const list = renderFlow(flow, info);
    let diagram = null;
    const holder = h("div", { class: "ws-flow-views" });
    const seg = h("div", {
      class: "ws-seg ws-jviews",
      role: "group",
      aria: { label: "Show the flow as" },
    });
    const show = (v) => {
      view = v;
      try {
        window.localStorage.setItem(VIEW_KEY, v);
      } catch {
        /* private mode: the choice lasts this page */
      }
      if (v === "diagram" && !diagram) diagram = renderDiagram(flow, info);
      holder.replaceChildren(v === "diagram" ? diagram : list);
      seg.replaceChildren(
        ...[
          ["list", "List"],
          ["diagram", "Diagram"],
        ].map(([k, label]) =>
          h(
            "button",
            {
              type: "button",
              class: k === v ? "on" : null,
              aria: { pressed: String(k === v) },
              data: { wsView: k },
              onclick: () => show(k),
            },
            label,
          ),
        ),
      );
    };
    show(view);
    return h("div", null, seg, holder);
  }
  // --- end am-journey-gaps ---

  // ---- banners ------------------------------------------------------------------------------------------------
  function autoPauseBanner(j, rates, lim) {
    if (!j.pausedFor?.startsWith("auto_")) return null;
    const opt = j.pausedFor === "auto_opt_out";
    const value = rates ? (opt ? rates.optOutPct : rates.failurePct) : null;
    const limit = lim[opt ? KEYS.optOut : KEYS.failure];
    return ui.banner({
      tone: "red",
      title: "Paused automatically.",
      text:
        (opt ? "The opt-out rate is " : "The failure rate is ") +
        (pct(value) ?? "not available") +
        ", past its limit of " +
        (num(limit) != null ? limit + "%" : "not available") +
        (rates
          ? " (" +
            (opt
              ? plural(rates.optedOut, "opt-out") +
                " of " +
                plural(rates.messaged, "patient") +
                " messaged"
              : plural(rates.failed, "failed send") +
                " of " +
                rates.tried +
                " tried") +
            ")."
          : ".") +
        " The owner and the approver were told. Fix the cause, then resume or stop it.",
    });
  }

  // ---- journey page -------------------------------------------------------------------------------------------
  function controls(ctx, s) {
    const j = s.journey;
    const may = mayAct(ctx.me, j);
    const st = j.status;
    const buttons = [];
    const hints = [];
    const id = j.journeyId;
    const run = (op, opts) => () =>
      runOp(ctx, j, op, { counts: s.counts, ...opts });
    if (st === "draft") {
      if (may)
        buttons.push(
          ui.button("Run test", run("test"), { data: { wsOp: "test" } }),
        );
      if (isApprover(ctx.me))
        buttons.push(
          ui.link(
            s.approvedNow ? "Approval page" : "Review for approval",
            "#ws/journey/" + id + "/approve",
            "ws-btn" + (s.approvedNow ? "" : " ws-btn-primary"),
          ),
        );
      const why = s.approvedNow
        ? null
        : !s.validation?.ok
          ? "Launch is off: the journey does not pass validation."
          : "Launch is off until marketing approves this version.";
      const hintId = "ws-j-launch-why";
      if (may || isApprover(ctx.me)) {
        buttons.push(
          h(
            "button",
            {
              type: "button",
              class: "ws-btn ws-btn-primary",
              disabled: why ? true : null,
              aria: { describedby: why ? hintId : null },
              data: { wsOp: "launch" },
              onclick: run("launch"),
            },
            "Launch",
          ),
        );
        if (why) hints.push(h("p", { class: "ws-hint", id: hintId }, why));
      }
    }
    if (may && st === "live")
      buttons.push(
        ui.button("Pause", run("pause"), { data: { wsOp: "pause" } }),
      );
    if (may && st === "paused")
      buttons.push(
        ui.button("Resume", run("resume"), {
          primary: true,
          data: { wsOp: "resume" },
        }),
      );
    if (may && st !== "stopped")
      buttons.push(
        ui.button("Edit", () => editDialog(ctx, s), { data: { wsOp: "edit" } }),
      );
    if (may && (st === "live" || st === "paused"))
      buttons.push(
        ui.button("Stop", run("stop"), {
          danger: true,
          data: { wsOp: "stop" },
        }),
      );
    if (st !== "draft")
      buttons.push(
        ui.link("Results", "#ws/journey/" + id + "/results", "ws-btn"),
      );
    // --- am-journey-gaps --- the clinical lead's one-time wording review (Flow 3.6)
    if ((s.allowed || []).includes("review"))
      buttons.push(
        ui.button("Review the wording", () => reviewOp(ctx, s), {
          primary: true,
          data: { wsOp: "review" },
        }),
      );
    if (isReviewer(ctx.me)) {
      if (!may && !isApprover(ctx.me))
        hints.push(
          h(
            "p",
            { class: "ws-hint" },
            s.clinicalReview?.required
              ? s.clinicalReview.review
                ? "This cohort's wording has been reviewed."
                : "As a clinical reviewer you review the wording once; the owner and marketing do the rest."
              : "This journey is not a clinical cohort, so it needs no clinical review.",
          ),
        );
      return h("div", { class: "ws-actionbar ws-jcontrols" }, buttons, hints);
    }
    // --- end am-journey-gaps ---
    if (!may && !isApprover(ctx.me))
      hints.push(
        h(
          "p",
          { class: "ws-hint" },
          "Only the journey's owner, its approver or a process admin can change it.",
        ),
      );
    return h("div", { class: "ws-actionbar ws-jcontrols" }, buttons, hints);
  }

  function editDialog(ctx, s) {
    const j = s.journey;
    const area = h("textarea", {
      class: "ws-input ws-textarea ws-jspec",
      rows: "10",
      spellcheck: "false",
    });
    // am-journey-gaps (C-J4): the current spec, to change here or in Claude
    if (s.spec) area.value = JSON.stringify(s.spec, null, 2);
    const f = ui.field(
      "Edited journey (the spec)",
      area,
      "Change the spec here, or ask Claude for it with your change and paste it. The page shows which steps change and whether marketing must approve again before anything is saved.",
    );
    ui.openDialog({
      title: "Edit: " + j.name,
      describe:
        "An edit makes a new version. It applies to patients who have not reached a changed step.",
      wide: true,
      body: h(
        "div",
        null,
        s.spec
          ? null
          : h(
              "p",
              { class: "ws-hint" },
              "The current spec did not come with the journey, so the edit starts in Claude.",
            ),
        f,
      ),
      actions: [
        { label: "Cancel", run: () => true },
        {
          label: "Preview edit",
          primary: true,
          run: ({ close }) => {
            let spec;
            try {
              spec = JSON.parse(area.value);
            } catch {
              f.setError(
                "That is not a journey spec. Paste the JSON Claude gave you.",
              );
              area.focus();
              return false;
            }
            f.setError("");
            close();
            void runOp(ctx, j, "edit", {
              counts: s.counts,
              spec,
              body: (r) =>
                facts([
                  [
                    "Version",
                    "v" + r.current?.version + " → v" + r.proposed?.version,
                  ],
                  [
                    "Changed steps",
                    r.proposed?.changed?.length
                      ? r.proposed.changed.join(", ")
                      : "None",
                  ],
                  [
                    "Approval",
                    r.proposed?.needsApproval
                      ? "Needed again: the wording changes"
                      : "Kept: timings only",
                  ],
                ]),
            });
            return false;
          },
        },
      ],
    });
  }

  function versionsTable(s, names) {
    if (!s.versions?.length)
      return ui.unknown("the journey has no stored versions");
    return tbl(
      { class: "ws-table ws-jtable" },
      h("caption", { class: "ws-sr" }, "Versions"),
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          ["Version", "By", "When", "What changed", "Test run"].map((t) =>
            h("th", { scope: "col" }, t),
          ),
        ),
      ),
      h(
        "tbody",
        null,
        s.versions
          .slice()
          .reverse()
          .map((v) =>
            h(
              "tr",
              null,
              h(
                "th",
                { scope: "row" },
                "v" + v.version,
                v.version === s.journey.approvedVersion
                  ? chip("approved", "blue")
                  : null,
              ),
              h("td", null, nameOf(names, v.createdBy)),
              h("td", null, ui.fmtTime(v.createdAt, api.today())),
              h(
                "td",
                null,
                v.version === 1
                  ? "First version"
                  : v.changed?.length
                    ? "Steps " + v.changed.join(", ")
                    : "No step changed",
              ),
              h(
                "td",
                null,
                v.testedAt
                  ? ui.fmtTime(v.testedAt, api.today())
                  : chip("Not tested", "amber"),
              ),
            ),
          ),
      ),
    );
  }
  function overdue(hd, dueHours, nowMs) {
    if (num(dueHours) == null || hd.crmStatus === "done") return false;
    return Date.parse(hd.at) + dueHours * 3_600_000 < nowMs;
  }
  function patientLink(ctx, ref) {
    return canRead(ctx.me)
      ? h(
          "a",
          {
            href: "#ws/conversation/" + ref,
            class: "ws-link",
            aria: { label: "Conversation of patient " + shortRef(ref) },
          },
          shortRef(ref),
        )
      : h("span", { title: "Patient ref" }, shortRef(ref));
  }
  function handOffTable(ctx, s, names, lim) {
    if (!s.handOffs?.length)
      return ui.emptyState({
        title: "No hand-offs yet.",
        detail:
          "A hand-off step or a reply that needs a person creates a worklist item for the lead's SLM.",
      });
    const due = lim[KEYS.handoffDue];
    const nowMs = Date.now();
    return tbl(
      { class: "ws-table ws-jtable" },
      h("caption", { class: "ws-sr" }, "Hand-offs"),
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          ["Patient", "When", "Why", "SLM", "Worklist"].map((t) =>
            h("th", { scope: "col" }, t),
          ),
        ),
      ),
      h(
        "tbody",
        null,
        s.handOffs.map((x) =>
          h(
            "tr",
            null,
            h("th", { scope: "row" }, patientLink(ctx, x.patientRef)),
            h("td", null, ui.fmtTime(x.at, api.today())),
            h(
              "td",
              null,
              x.urgent ? chip("Urgent", "red") : null,
              " " +
                (x.reason === "step"
                  ? "Hand-off step"
                  : INTENTS[x.reason] || x.reason || ""),
            ),
            h(
              "td",
              null,
              x.slm ? nameOf(names, x.slm) : ui.unknown("no SLM found"),
            ),
            h(
              "td",
              null,
              x.worklistItemId || ui.unknown("no item"),
              " ",
              chip(
                x.crmStatus
                  ? x.crmStatus === "done"
                    ? "Done"
                    : "Open"
                  : "Status not available",
                x.crmStatus === "done" ? "green" : "neutral",
              ),
              overdue(x, due, nowMs)
                ? chip("Overdue (" + due + " h limit)", "red")
                : null,
            ),
          ),
        ),
      ),
    );
  }
  function patientsTable(ctx, s) {
    const rows = s.patients || [];
    return h(
      "details",
      { class: "ws-jpatients" },
      h("summary", null, "Patients by ref (" + rows.length + " shown)"),
      rows.length
        ? tbl(
            { class: "ws-table ws-jtable" },
            h("caption", { class: "ws-sr" }, "Patients"),
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                ["Patient", "Group", "Where", "Replied", "Choice"].map((t) =>
                  h("th", { scope: "col" }, t),
                ),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((p) =>
                h(
                  "tr",
                  null,
                  h("th", { scope: "row" }, patientLink(ctx, p.patientRef)),
                  h("td", null, p.group === "holdout" ? "Holdout" : "Messaged"),
                  h(
                    "td",
                    null,
                    p.closure
                      ? "Ended: " + (CLOSURES[p.closure] || p.closure)
                      : p.step
                        ? "At " + p.step
                        : ui.unknown(),
                  ),
                  h("td", null, p.replied ? "Yes" : "No"),
                  h("td", null, p.lastChoice || "—"),
                ),
              ),
            ),
          )
        : h("p", { class: "ws-hint" }, "No patients enrolled."),
    );
  }

  async function renderJourney(ctx) {
    const id = ctx.id;
    const [s, lim, names, res] = await Promise.all([
      api.journey(id),
      limits(),
      peopleNames(),
      api.journeyResults(id).catch(() => null),
    ]);
    if (!ctx.live()) return;
    if (!s?.ok) return ctx.paint(refused(s));
    const j = s.journey;
    ctx.setTitle(j.name);
    const rates = res?.ok ? res.rates : null;
    const launched = j.status !== "draft";
    const failures = s.validation?.failures || [];
    const stuck = j.stuck?.count || 0;
    const head = h(
      "section",
      { class: "ws-card ws-jhead", aria: { label: "About this journey" } },
      h(
        "div",
        { class: "ws-card-row" },
        h(
          "div",
          { class: "ws-chips" },
          stateChip(stateOf(j)),
          chip(j.journeyId + " · v" + j.version),
        ),
        ui.link("All journeys", "#ws/journeys", "ws-link"),
      ),
      facts([
        ["Owner", nameOf(names, j.owner)],
        ["Units", unitLabel(ctx, j.units)],
        [
          "Approval",
          s.approvedNow
            ? "Approved by " +
              nameOf(names, j.approvedBy) +
              " (v" +
              j.approvedVersion +
              ")"
            : j.approvedVersion
              ? "v" +
                j.approvedVersion +
                " approved; v" +
                j.version +
                " needs approval"
              : "Not approved yet",
        ],
        [
          "Audience",
          launched
            ? plural(s.counts.messaged + s.counts.holdout, "patient") +
              " (" +
              s.counts.holdout +
              " held out)"
            : ui.unknown("counted when marketing previews the approval"),
        ],
        ["Live patients", launched ? String(s.counts.open) : "Not launched"],
        [
          "Opt-out",
          rates
            ? rateCell(
                rates.optOutPct,
                lim[KEYS.optOut],
                rates.messaged,
                lim[KEYS.minSends],
                "Opt-out rate",
              )
            : launched
              ? ui.unknown(res?.message)
              : "Not launched",
        ],
        [
          "Failures",
          rates
            ? rateCell(
                rates.failurePct,
                lim[KEYS.failure],
                rates.tried,
                lim[KEYS.minSends],
                "Failure rate",
              )
            : launched
              ? ui.unknown(res?.message)
              : "Not launched",
        ],
        ["Stuck", stuckCell(j)],
        [
          "Patient share today",
          s.sharesToday
            ? s.sharesToday.used +
              " of " +
              s.sharesToday.cap +
              " new conversations; " +
              s.sharesToday.waiting +
              " waiting"
            : ui.unknown(),
        ],
      ]),
      controls(ctx, s),
    );
    const banners = [
      autoPauseBanner(j, rates, lim),
      j.status === "paused" && !j.pausedFor?.startsWith("auto_")
        ? ui.banner({
            tone: "amber",
            title: PAUSED_FOR[j.pausedFor] || "Paused.",
            text:
              "Nothing is sent until it is resumed; " +
              plural(s.counts.open, "patient") +
              " wait where they are.",
          })
        : null,
      failures.length
        ? ui.banner({
            tone: "red",
            title: "This version does not pass validation.",
            text:
              plural(failures.length, "problem") +
              ", shown on the steps they name below. It cannot be tested, approved or launched until they are fixed.",
          })
        : null,
      stuck
        ? ui.banner({
            tone: "amber",
            title: plural(stuck, "patient") + " stuck.",
            text:
              "The daily check of " +
              ui.fmtDay(j.stuck.day) +
              " found patients with no next step and no ending.",
          })
        : null,
    ];
    ctx.paint(
      banners,
      head,
      section(
        "Flow",
        launched
          ? "Each step with the patients on it now. Branches show the button tapped or “no reply”."
          : "Each step as drafted. Branches show the button tapped or “no reply”.",
        flowViews(s.flow, {
          // am-journey-gaps: list or diagram
          atStep: s.atStep,
          closures: s.closures,
          failures,
          launched,
        }),
      ),
      monitoring(ctx, s, res, lim, names),
      section(
        "Versions",
        "Each edit is a new version; patients keep the version they started on until a changed step.",
        versionsTable(s, names),
      ),
      section(
        "Hand-offs",
        num(lim[KEYS.handoffDue]) != null
          ? "Worklist items for the SLM. An open one is overdue after " +
              lim[KEYS.handoffDue] +
              " h (from the settings)."
          : "Worklist items for the SLM.",
        handOffTable(ctx, s, names, lim),
      ),
      launched ? patientsTable(ctx, s) : null,
    );
  }

  // ---- monitoring prompts (US-3.25) ------------------------------------------------------------------------------
  const PROMPTS = [
    ["health", "Journey health"],
    ["silent", "Non-responders"],
    ["choices", "Choice analysis"],
    ["conversion", "Conversion"],
    ["handoffs", "Overdue hand-offs"],
    ["weekly", "Weekly review"],
  ];
  function minGroup(lim) {
    if (num(lim[KEYS.minGroup]) != null)
      return {
        n: lim[KEYS.minGroup],
        why: "the results minimum in the settings",
      };
    if (num(lim[KEYS.minSends]) != null)
      return {
        n: lim[KEYS.minSends],
        why: "the engine's minimum sends before it judges a rate (a results minimum is not a setting yet)",
      };
    return null;
  }
  function proposalList(ctx, j, items) {
    if (!items.length)
      return h(
        "p",
        { class: "ws-hint" },
        "No action proposed: nothing here passes a limit from the settings.",
      );
    return h(
      "ul",
      { class: "ws-rows ws-jprops" },
      items.map((p, i) =>
        h(
          "li",
          { class: "ws-row", tabindex: "0", data: { wsRow: "jp-" + i } },
          h(
            "div",
            { class: "ws-row-main" },
            h("div", { class: "ws-row-title" }, p.title),
            h("p", { class: "ws-hint" }, p.why),
          ),
          h(
            "div",
            { class: "ws-row-actions" },
            ui.button("Raise as action", () => raiseDialog(ctx, j, p), {
              small: true,
            }),
          ),
        ),
      ),
    );
  }
  function tiles(pairs) {
    return h(
      "div",
      { class: "ws-tiles ws-jtiles" },
      pairs.map(([label, value]) =>
        h(
          "div",
          { class: "ws-tile" },
          h("span", { class: "ws-tile-n" }, value == null ? "—" : value),
          h("span", { class: "ws-tile-t" }, label),
          value == null ? ui.unknown() : null,
        ),
      ),
    );
  }
  function simpleTable(caption, head, rows) {
    return tbl(
      { class: "ws-table ws-jtable" },
      h("caption", { class: "ws-sr" }, caption),
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          head.map((t) => h("th", { scope: "col" }, t)),
        ),
      ),
      h(
        "tbody",
        null,
        rows.map((r) =>
          h(
            "tr",
            null,
            r.map((c, i) =>
              i ? h("td", null, c) : h("th", { scope: "row" }, c),
            ),
          ),
        ),
      ),
    );
  }

  async function prompt(ctx, key, s, res, lim, names) {
    const j = s.journey;
    const rates = res?.ok ? res.rates : null;
    const flowNodes = new Map(s.flow.nodes.map((n) => [n.id, n]));
    const patients = (s.patients || []).filter((p) => p.group === "messaged");
    if (key === "health") {
      const props = [];
      const opt = lim[KEYS.optOut];
      const fail = lim[KEYS.failure];
      if (rates && num(opt) != null && rates.optOutPct > opt)
        props.push({
          title:
            "Review the wording of “" +
            j.name +
            "”: opt-outs at " +
            pct(rates.optOutPct),
          why: "Over the " + opt + "% opt-out limit in the settings.",
          type: "marketing",
        });
      if (rates && num(fail) != null && rates.failurePct > fail)
        props.push({
          title: "Find why sends fail in “" + j.name + "”",
          why:
            "Failure rate " +
            pct(rates.failurePct) +
            " is over the " +
            fail +
            "% limit.",
          type: "process",
        });
      if (j.stuck?.count)
        props.push({
          title:
            "Give the " +
            plural(j.stuck.count, "stuck patient") +
            " in “" +
            j.name +
            "” an ending",
          why: "The daily check found patients with no next step.",
          type: "process",
        });
      return [
        tiles([
          ["Live patients", j.status === "draft" ? null : s.counts.open],
          ["Opt-out", rates ? pct(rates.optOutPct) : null],
          ["Failures", rates ? pct(rates.failurePct) : null],
          ["Stuck", j.stuck ? j.stuck.count : null],
          [
            "Waiting for today's share",
            s.sharesToday ? s.sharesToday.waiting : null,
          ],
        ]),
        props,
      ];
    }
    // --- am-journey-gaps --- non-responders and choices from the engine's full reads (every enrolment)
    if (key === "silent") {
      const r = await api.journeyNonResponders(j.journeyId);
      if (!r?.ok) return [ui.unknown(r?.message || "not available"), []];
      const props = r.byStep.map((x) => ({
        title:
          "Call the " +
          plural(x.patients, "non-responder") +
          " waiting at “" +
          x.step +
          "” in “" +
          j.name +
          "”",
        why:
          "Messaged, no reply yet, still in the journey" +
          (x.nextIfSilent ? "; next if silent: " + x.nextIfSilent + "." : "."),
        type: "lead",
      }));
      const closed = Object.entries(r.closed || {});
      return [
        tiles([
          ["Messaged", r.messaged],
          ["Never replied", r.silent],
          ["Still in the journey", r.open],
        ]),
        r.byStep.length
          ? simpleTable(
              "Non-responders by step",
              ["Step", "Patients", "Next if still silent"],
              r.byStep.map((x) => [
                x.step,
                String(x.patients),
                x.nextIfSilent
                  ? x.nextIfSilent +
                    (x.nextKind
                      ? " (" + (KINDS[x.nextKind] || x.nextKind) + ")"
                      : "")
                  : "—",
              ]),
            )
          : h("p", { class: "ws-hint" }, "No open patient is without a reply."),
        closed.length
          ? h(
              "p",
              { class: "ws-hint" },
              "Ended without a reply: " +
                closed
                  .map(([c, n]) => (CLOSURES[c] || c) + " " + n)
                  .join(", ") +
                ".",
            )
          : null,
        r.refs.length && canRead(ctx.me)
          ? h(
              "details",
              { class: "ws-jrefs" },
              h(
                "summary",
                null,
                "Open the conversations (" +
                  r.refs.length +
                  (r.refsCapped ? ", first 200" : "") +
                  ")",
              ),
              h(
                "ul",
                { class: "ws-jreflist" },
                r.refs.map((ref) => h("li", null, patientLink(ctx, ref))),
              ),
            )
          : null,
        props,
      ];
    }
    if (key === "choices") {
      const r = await api.journeyChoices(j.journeyId);
      if (!r?.ok) return [ui.unknown(r?.message || "not available"), []];
      const props = [];
      for (const c of r.choices)
        if (c.endsAs === "declined")
          props.push({
            title:
              "Follow up the " +
              plural(c.patients, "patient") +
              " who chose “" +
              c.button +
              "” in “" +
              j.name +
              "”",
            why: "That choice ends the journey as declined.",
            type: "lead",
          });
      const intents = Object.entries(r.intents || {});
      return [
        tiles([
          ["Messaged", r.messaged],
          ["Replied", r.replied],
          ["Tapped a button", r.tapped],
        ]),
        r.choices.length
          ? simpleTable(
              "Choices by step",
              ["Step and button", "Taps", "Leads to"],
              r.choices.map((c) => [
                c.step + ": " + c.button,
                String(c.patients),
                c.endsAs
                  ? c.leadsTo +
                    " (ends " +
                    (CLOSURES[c.endsAs] || c.endsAs) +
                    ")"
                  : c.leadsTo || "—",
              ]),
            )
          : h("p", { class: "ws-hint" }, "No button taps yet."),
        intents.length
          ? h(
              "p",
              { class: "ws-hint" },
              "Free-text replies sorted as: " +
                intents
                  .map(([k, n]) => (INTENTS[k] || k) + " " + n)
                  .join(", ") +
                ".",
            )
          : null,
        ...(r.notes || []).map((n) => h("p", { class: "ws-hint" }, n)),
        props,
      ];
    }
    // --- end am-journey-gaps ---
    if (key === "conversion") {
      if (!res?.ok)
        return [ui.unknown(res?.message || "results not available"), []];
      const min = minGroup(lim);
      const props = [];
      const fair =
        min && res.messaged.patients >= min.n && res.holdout.patients >= min.n;
      if (
        fair &&
        num(res.admittedPctDifference) != null &&
        res.admittedPctDifference <= 0
      )
        props.push({
          title:
            "Rethink “" + j.name + "”: no lift in admissions over the holdout",
          why:
            "Admitted " +
            pct(res.messaged.admittedPct) +
            " messaged against " +
            pct(res.holdout.admittedPct) +
            " held out.",
          type: "marketing",
        });
      return [resultsTable(res, lim), props];
    }
    if (key === "handoffs") {
      const due = lim[KEYS.handoffDue];
      if (num(due) == null)
        return [ui.unknown("the hand-off limit is not set"), []];
      const late = (s.handOffs || []).filter((x) =>
        overdue(x, due, Date.now()),
      );
      const bySlm = {};
      for (const x of late) bySlm[x.slm || ""] = (bySlm[x.slm || ""] || 0) + 1;
      const props = Object.entries(bySlm)
        .filter(([slm]) => slm)
        .map(([slm, n]) => ({
          title:
            "Clear " +
            plural(n, "overdue hand-off") +
            " from “" +
            j.name +
            "” (" +
            nameOf(names, slm) +
            ")",
          why: "Open past the " + due + " h limit in the settings.",
          type: "lead",
          ownerId: slm,
        }));
      return [
        late.length
          ? simpleTable(
              "Overdue hand-offs",
              ["Patient", "Handed off", "SLM", "Worklist item"],
              late.map((x) => [
                patientLink(ctx, x.patientRef),
                ui.fmtTime(x.at, api.today()),
                x.slm ? nameOf(names, x.slm) : ui.unknown("no SLM"),
                x.worklistItemId || "—",
              ]),
            )
          : h(
              "p",
              { class: "ws-hint" },
              "No hand-off is open past " + due + " h.",
            ),
        props,
      ];
    }
    // --- am-journey-gaps --- weekly review: the engine's weekly read, with each journey's holdout result
    const wk = await api.journeyWeekly();
    if (!wk?.ok) return [ui.unknown(wk?.message || "not available"), []];
    const rows = [];
    const props = [];
    const min = minGroup(lim);
    for (const x of wk.journeys || []) {
      const r = await api.journeyResults(x.journeyId).catch(() => null);
      const fair =
        r?.ok &&
        min &&
        r.messaged.patients >= min.n &&
        r.holdout.patients >= min.n;
      rows.push([
        h("a", { href: "#ws/journey/" + x.journeyId }, x.name),
        stateChip(stateOf(x)),
        String(x.enrolledThisWeek),
        String(x.repliedThisWeek),
        String(x.optedOutThisWeek),
        x.handOffsThisWeek +
          (x.handOffsOverdue ? " (" + x.handOffsOverdue + " overdue)" : ""),
        r?.ok
          ? fair
            ? signed(r.admittedPctDifference)
            : "Too few to compare"
          : ui.unknown(),
      ]);
      if (x.needsDecision)
        props.push({
          title:
            x.needsDecision === "stuck"
              ? "Give the stuck patients in “" + x.name + "” an ending"
              : "Decide on “" + x.name + "”: fix and resume, or stop",
          why:
            PAUSED_FOR[x.pausedFor] ||
            (x.needsDecision === "stuck"
              ? "The daily check found patients with no next step."
              : "Paused."),
          type: x.needsDecision === "stuck" ? "process" : "marketing",
          journey: x,
        });
      if (x.handOffsOverdue)
        props.push({
          title:
            "Clear " +
            plural(x.handOffsOverdue, "overdue hand-off") +
            " from “" +
            x.name +
            "”",
          why: "Open past the hand-off limit in the settings.",
          type: "lead",
          journey: x,
        });
    }
    return [
      h(
        "p",
        { class: "ws-hint" },
        "Since " +
          ui.fmtLong(wk.since) +
          " (" +
          plural(wk.days, "day") +
          ", the weekly review setting). " +
          plural(wk.needDecision, "journey needs", "journeys need") +
          " a decision.",
      ),
      rows.length
        ? simpleTable(
            "Journeys this week",
            [
              "Journey",
              "Status",
              "Enrolled",
              "Replied",
              "Opted out",
              "Hand-offs",
              "Admitted vs holdout",
            ],
            rows,
          )
        : h("p", { class: "ws-hint" }, "No launched journey in your units."),
      props,
    ];
    // --- end am-journey-gaps ---
  }
  function monitoring(ctx, s, res, lim, names) {
    const panel = h("div", { class: "ws-jprompt", aria: { live: "polite" } });
    let current = null;
    const seg = h("div", {
      class: "ws-seg ws-jprompts",
      role: "group",
      aria: { label: "Monitoring prompts" },
    });
    const draw = () =>
      seg.replaceChildren(
        ...PROMPTS.map(([key, label]) =>
          h(
            "button",
            {
              type: "button",
              class: key === current ? "on" : null,
              aria: { pressed: String(key === current) },
              onclick: () => open(key),
            },
            label,
          ),
        ),
      );
    async function open(key) {
      current = key;
      draw();
      panel.replaceChildren(ui.loading());
      let out;
      try {
        out = await prompt(ctx, key, s, res, lim, names);
      } catch (e) {
        out = [ui.errorState(e?.message), []];
      }
      if (!ctx.live() || current !== key) return;
      const [dash, props] = [out.slice(0, -1), out[out.length - 1]];
      const label = PROMPTS.find(([k]) => k === key)[1];
      panel.replaceChildren(
        h("h3", { class: "ws-flow-sub" }, label),
        ...dash.flat(),
        h("h3", { class: "ws-flow-sub" }, "Proposed actions"),
        proposalList(ctx, s.journey, props),
      );
    }
    draw();
    panel.append(
      h(
        "p",
        { class: "ws-hint" },
        "Pick a prompt to see its numbers and the actions it proposes. Each action can go into the ledger.",
      ),
    );
    return section(
      "Monitoring",
      "The six journey prompts, from the engine's reads.",
      seg,
      panel,
    );
  }
  function raiseDialog(ctx, j, p) {
    const journey = p.journey || j;
    const title = h("input", {
      class: "ws-input",
      value: p.title.slice(0, 200),
      maxlength: "200",
    });
    const due = h("input", {
      class: "ws-input",
      type: "date",
      min: api.today(),
      value: api.addDays(api.today(), 7),
    });
    const fTitle = ui.field("Title", title);
    const fDue = ui.field("Due date", due);
    ui.openDialog({
      title: "Raise as action",
      describe:
        "The action is linked to the journey " +
        journey.journeyId +
        " and goes into the ledger after you confirm.",
      body: h(
        "div",
        { class: "ws-form" },
        fTitle,
        fDue,
        h("p", { class: "ws-hint" }, p.why),
      ),
      actions: [
        { label: "Cancel", run: () => true },
        {
          label: "Preview",
          primary: true,
          run: async ({ message, close }) => {
            if (!title.value.trim()) {
              fTitle.setError("Give it a title.");
              return false;
            }
            const r = await api.previewRaise({
              title: title.value.trim(),
              expectedResult: p.why + " (journey " + journey.journeyId + ")",
              type: p.type || "marketing",
              unitKey: journey.units[0],
              ownerId: p.ownerId || ctx.me.userId,
              target: {
                kind: "lead_list",
                key: journey.journeyId,
                label: "Journey " + journey.name,
              },
              verification: "raiser",
              dueDate: due.value,
            });
            if (!r?.ok) {
              message.textContent = r?.message || "Not possible.";
              return false;
            }
            close();
            const key = newKey();
            const saved = await ui.confirmPreview({
              title: "Raise this action?",
              preview: r.preview,
              body: ws.actionCard
                ? ws.actionCard(r.preview.proposed, {}, ctx.units)
                : h("p", null, r.preview.proposed?.title),
              confirmLabel: "Raise action",
              onConfirm: () =>
                api.confirm({ token: r.preview.token, idempotencyKey: key }),
            });
            if (saved?.ok)
              ui.toast(
                "Raised " +
                  (saved.result?.actionId || "the action") +
                  ": " +
                  title.value.trim(),
                "green",
              );
            return false;
          },
        },
      ],
    });
  }

  // ---- results (US-3.23) ----------------------------------------------------------------------------------------
  const signed = (v) =>
    num(v) == null
      ? "—"
      : (v > 0 ? "+" : "") + Math.round(v * 10) / 10 + " points";
  function resultsTable(res, lim) {
    const min = minGroup(lim);
    const small = (g) => !min || g.patients < min.n;
    const pctCell = (g) =>
      !min
        ? ui.unknown("no minimum group size")
        : small(g)
          ? chip("Too few to compare", "amber")
          : (pct(g.admittedPct) ?? "—");
    const diff = !min
      ? ui.unknown("no minimum group size")
      : small(res.messaged) ||
          small(res.holdout) ||
          num(res.admittedPctDifference) == null
        ? chip("Too few to compare", "amber")
        : signed(res.admittedPctDifference);
    const row = (label, k) => [
      label,
      String(res.messaged[k]),
      String(res.holdout[k]),
    ];
    return h(
      "div",
      { class: "ws-jresults" },
      tbl(
        { class: "ws-table ws-jtable ws-jcompare" },
        h("caption", { class: "ws-sr" }, "Messaged group against the holdout"),
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            ["", "Messaged", "Holdout"].map((t, i) =>
              h(i ? "th" : "td", i ? { scope: "col" } : null, t),
            ),
          ),
        ),
        h(
          "tbody",
          null,
          [
            row("Patients", "patients"),
            row("Messaged", "messaged"),
            row("Replied", "replied"),
            row("Booked", "booked"),
            row("Admitted", "admitted"),
            ["Admitted %", pctCell(res.messaged), pctCell(res.holdout)],
            row("Opted out", "optedOut"),
          ].map((r) =>
            h(
              "tr",
              null,
              h("th", { scope: "row" }, r[0]),
              h("td", null, r[1]),
              h("td", null, r[2]),
            ),
          ),
        ),
      ),
      h(
        "p",
        { class: "ws-jdiff" },
        h("b", null, "Admitted, messaged against holdout: "),
        diff,
      ),
      min
        ? h(
            "p",
            { class: "ws-hint" },
            "Groups under " +
              min.n +
              " patients show “too few to compare” (" +
              min.why +
              ").",
          )
        : null,
    );
  }
  async function renderResults(ctx) {
    const [res, lim] = await Promise.all([
      api.journeyResults(ctx.id),
      limits(),
    ]);
    if (!ctx.live()) return;
    if (!res?.ok) return ctx.paint(refused(res, "Results are not available."));
    const j = res.journey;
    ctx.setTitle("Results: " + j.name);
    ctx.paint(
      h(
        "div",
        { class: "ws-card-row ws-jback" },
        h(
          "div",
          { class: "ws-chips" },
          stateChip(stateOf(j)),
          chip(j.journeyId + " · v" + j.version),
        ),
        ui.link("Back to the journey", "#ws/journey/" + j.journeyId, "ws-link"),
      ),
      j.status === "draft"
        ? ui.emptyState({
            title: "Not launched yet.",
            detail: "Results start once the journey is live.",
          })
        : h(
            "section",
            { class: "ws-card", aria: { labelledby: "ws-j-res-h" } },
            h(
              "h2",
              { class: "ws-card-h", id: "ws-j-res-h" },
              "Messaged against the holdout",
            ),
            resultsTable(res, lim),
            res.rates
              ? facts([
                  [
                    "Opt-out",
                    rateCell(
                      res.rates.optOutPct,
                      lim[KEYS.optOut],
                      res.rates.messaged,
                      lim[KEYS.minSends],
                      "Opt-out rate",
                    ),
                  ],
                  [
                    "Failures",
                    rateCell(
                      res.rates.failurePct,
                      lim[KEYS.failure],
                      res.rates.tried,
                      lim[KEYS.minSends],
                      "Failure rate",
                    ),
                  ],
                ])
              : null,
            res.notes?.length
              ? h(
                  "ul",
                  { class: "ws-hint ws-jnotes" },
                  res.notes.map((n) => h("li", null, n)),
                )
              : null,
          ),
    );
  }

  // ---- approval (US-3.8, 3.9) -----------------------------------------------------------------------------------
  function samplesOf(flow) {
    return flow.nodes.filter((n) => n.kind === "message");
  }
  // --- am-journey-gaps --- C-J2 exclusions and C-J3 wording in every language
  const EXCLUDED = {
    converted: "already converted",
    opted_out: "opted out",
    do_not_disturb: "do not disturb",
    slm_contacted_recently: "called recently",
    in_live_journey: "in another live journey",
  };
  function excludedText(ex) {
    if (!ex) return ui.unknown("not counted");
    const parts = Object.entries(ex).filter(([, n]) => n > 0);
    return parts.length
      ? parts.map(([k, n]) => (EXCLUDED[k] || k) + " " + n).join(", ")
      : "None";
  }
  const LANGS = {
    en: "English",
    te: "Telugu",
    hi: "Hindi",
    ur: "Urdu",
    or: "Odia",
    ta: "Tamil",
    mr: "Marathi",
  };
  const langName = (l) => LANGS[l] || l;
  /** Wording rows for every message step and language: from a preview's samples or the spec. */
  function wordingRows(samples) {
    const rows = [];
    for (const x of samples)
      for (const [l, w] of Object.entries(x.byLanguage || {}))
        rows.push([
          x.step + " · " + langName(l),
          w.text || ui.unknown("missing"),
          x.template || "Free text",
          (w.buttons || []).filter(Boolean).join(", ") || "—",
        ]);
    return rows;
  }
  function samplesFromSpec(spec) {
    return (spec?.steps || [])
      .filter((x) => x.kind === "message")
      .map((x) => ({
        step: x.id,
        template: x.template?.name || null,
        byLanguage: Object.fromEntries(
          (spec.languages || []).map((l) => [
            l,
            {
              text: x.text?.[l] ?? null,
              buttons: (x.buttons || []).map((b) => b.label?.[l] ?? null),
            },
          ]),
        ),
      }));
  }
  // --- end am-journey-gaps ---
  function approvalBody(r) {
    const f = r.proposed || {};
    return h(
      "div",
      null,
      facts([
        ["Audience", plural(num(f.audienceSize) ?? 0, "patient")],
        ["Messaged", plural(num(f.messaged) ?? 0, "patient")],
        [
          "Holdout",
          num(f.holdoutPct) != null
            ? f.holdoutPct + "% get nothing"
            : ui.unknown(),
        ],
        ["Excluded", excludedText(f.excluded)], // am-journey-gaps
        [
          "Longest path",
          num(f.longestDays) != null
            ? plural(f.longestDays, "day")
            : ui.unknown(),
        ],
        [
          "Cost at most",
          f.cost
            ? "₹" +
              f.cost.rupeesAtMost +
              " (" +
              plural(f.cost.templatesPerPatientAtMost, "template") +
              " per patient)"
            : ui.unknown(),
        ],
        ["Consent", "Confirmed by you"],
      ]),
      h("h3", { class: "ws-flow-sub" }, "Sample messages"),
      simpleTable(
        "Sample messages",
        ["Step", "Wording", "Template", "Buttons"],
        // am-journey-gaps: every language the journey sends in
        (f.samples || []).some((x) => x.byLanguage)
          ? wordingRows(f.samples)
          : (f.samples || []).map((x) => [
              x.step,
              x.text || ui.unknown(),
              x.template || "Free text",
              (x.buttons || []).join(", ") || "—",
            ]),
      ),
      h(
        "p",
        { class: "ws-hint" },
        "Wording in every language the journey sends in" +
          (f.languages?.length
            ? ": " + f.languages.map(langName).join(", ") + "."
            : "."),
      ),
      h("h3", { class: "ws-flow-sub" }, "Schedule"),
      (f.schedule || []).length
        ? simpleTable(
            "Schedule",
            ["Step", "Waits"],
            f.schedule.map((x) => [x.step, x.hours + " h"]),
          )
        : h("p", { class: "ws-hint" }, "No waits."),
    );
  }
  async function renderApprove(ctx) {
    const [s, names] = await Promise.all([api.journey(ctx.id), peopleNames()]);
    if (!ctx.live()) return;
    if (!s?.ok) return ctx.paint(refused(s));
    const j = s.journey;
    ctx.setTitle("Approve: " + j.name);
    const me = ctx.me;
    const tested = s.versions?.find((v) => v.version === j.version)?.testedAt;
    const valid = !!s.validation?.ok;
    const box = h("input", {
      type: "checkbox",
      id: "ws-j-consent",
      class: "ws-check",
    });
    const whyId = "ws-j-approve-why";
    const why = h("p", { class: "ws-hint", id: whyId });
    const previewBtn = h(
      "button",
      {
        type: "button",
        class: "ws-btn ws-btn-primary",
        disabled: true,
        aria: { describedby: whyId },
        data: { wsOp: "approve" },
        onclick: () =>
          runOp(ctx, j, "approve", {
            counts: s.counts,
            consent: box.checked,
            body: approvalBody,
          }),
      },
      "Preview approval",
    );
    const sync = () => {
      const reason = !isApprover(me)
        ? "Only the Marketing Head or a Marketing Manager approves journeys."
        : !valid
          ? "The journey does not pass validation."
          : j.status !== "draft"
            ? "Only a draft is approved here; an edited live journey's new version is a draft."
            : !box.checked
              ? "Tick the consent box to preview the approval."
              : "";
      previewBtn.disabled = !!reason;
      why.textContent =
        reason ||
        "The preview counts the audience and the cost. Nothing is recorded until you confirm.";
    };
    box.addEventListener("change", sync);
    sync();
    const launchWhy = s.approvedNow
      ? null
      : "Launch stays off until there is a current approval for this version.";
    const checks = h(
      "ul",
      { class: "ws-jchecks" },
      h(
        "li",
        null,
        valid
          ? chip("Passes validation", "green")
          : chip("Does not pass validation", "red"),
      ),
      h(
        "li",
        null,
        tested
          ? chip("Tested " + ui.fmtTime(tested, api.today()), "green")
          : chip("Not tested on the test numbers", "amber"),
      ),
      h(
        "li",
        null,
        s.approvedNow
          ? chip("Approved by " + nameOf(names, j.approvedBy), "blue")
          : chip("No current approval", "neutral"),
      ),
    );
    ctx.paint(
      h(
        "div",
        { class: "ws-card-row ws-jback" },
        h(
          "div",
          { class: "ws-chips" },
          stateChip(stateOf(j)),
          chip(j.journeyId + " · v" + j.version),
          chip(unitLabel(ctx, j.units)),
        ),
        ui.link("Back to the journey", "#ws/journey/" + j.journeyId, "ws-link"),
      ),
      !isApprover(me)
        ? ui.banner({
            tone: "blue",
            title: "For marketing.",
            text: "You can read what the approver sees; only the Marketing Head or a Marketing Manager approves.",
          })
        : null,
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-j-ap-h" } },
        h("h2", { class: "ws-card-h", id: "ws-j-ap-h" }, "Before you approve"),
        checks,
        s.validation?.failures?.length
          ? h(
              "ul",
              { class: "ws-jfails" },
              s.validation.failures.map((f) =>
                h(
                  "li",
                  null,
                  ui.icon("alert"),
                  (f.step ? "Step " + f.step + ": " : "") + f.message,
                ),
              ),
            )
          : null,
        facts([
          ["Owner", nameOf(names, j.owner)],
          ["Audience", ui.unknown("counted in the preview")],
          ["Excluded", ui.unknown("counted in the preview")], // am-journey-gaps
          ["Cost at most", ui.unknown("worked out in the preview")],
        ]),
      ),
      section(
        "Sample messages",
        "As drafted, in every language the journey sends in.", // am-journey-gaps
        simpleTable(
          "Sample messages",
          ["Step", "Wording", "Template", "Buttons"],
          s.spec
            ? wordingRows(samplesFromSpec(s.spec))
            : samplesOf(s.flow).map((n) => [
                n.id,
                n.label,
                n.template || "Free text",
                (n.buttons || []).join(", ") || "—",
              ]),
        ),
      ),
      section(
        "Schedule",
        "The waits between steps.",
        simpleTable(
          "Schedule",
          ["Step", "Kind", "Waits"],
          s.flow.nodes
            .filter((n) => n.kind === "wait" || n.kind === "choice")
            .map((n) => [n.id, KINDS[n.kind], n.hours + " h"]),
        ),
      ),
      h(
        "section",
        {
          class: "ws-card ws-jconsent",
          aria: { labelledby: "ws-j-consent-h" },
        },
        h(
          "h2",
          { class: "ws-card-h", id: "ws-j-consent-h" },
          "Consent and approval",
        ),
        h(
          "label",
          { class: "ws-radio", for: "ws-j-consent" },
          box,
          "I confirm that consent to message this audience is in place. Consent is the marketing team's responsibility; the server records this confirmation with the approval.",
        ),
        h("div", { class: "ws-jbar" }, previewBtn, why),
      ),
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-j-launch-h" } },
        h("h2", { class: "ws-card-h", id: "ws-j-launch-h" }, "Launch"),
        h(
          "div",
          { class: "ws-jbar" },
          h(
            "button",
            {
              type: "button",
              class: "ws-btn",
              disabled:
                launchWhy || !mayAct(me, j) || j.status !== "draft"
                  ? true
                  : null,
              aria: { describedby: "ws-j-launch-note" },
              data: { wsOp: "launch" },
              onclick: () => runOp(ctx, j, "launch", { counts: s.counts }),
            },
            "Launch",
          ),
          h(
            "p",
            { class: "ws-hint", id: "ws-j-launch-note" },
            launchWhy ||
              (j.status !== "draft"
                ? "Already launched."
                : mayAct(me, j)
                  ? "Approved for this version: it can launch."
                  : "Approved: the owner launches it."),
          ),
        ),
      ),
    );
  }

  // ---- conversation (US-3.24) -----------------------------------------------------------------------------------
  const VERB = {
    template: "sent the template",
    text: "sent a message",
    system: "sent a system message",
    button: "tapped a button",
    reply: "replied",
  };
  function message(m, today) {
    const out = m.direction === "out";
    return h(
      "li",
      { class: "ws-ev ws-jmsg ws-jmsg-" + (out ? "out" : "in") },
      h(
        "span",
        { class: "ws-ev-ch ws-ch-whatsapp" },
        ui.icon("whatsapp", "WhatsApp"),
      ),
      h(
        "div",
        { class: "ws-ev-body" },
        h(
          "p",
          { class: "ws-ev-head" },
          h(
            "b",
            null,
            m.status === "opt_out_on_call" ? "Staff" : out ? "CARE" : "Patient",
          ),
          " " +
            (m.status === "opt_out_on_call" // am-journey-gaps
              ? "recorded an opt-out the patient gave on a call"
              : VERB[m.kind] || m.kind) +
            " ",
          h(
            "span",
            { class: "ws-sub" },
            out ? "from the patient number" : "on WhatsApp",
          ),
          h(
            "time",
            { class: "ws-ev-time", datetime: m.at },
            ui.fmtTime(m.at, today),
          ),
        ),
        h(
          "p",
          { class: "ws-chips ws-jmsg-meta" },
          m.step ? chip("Step " + m.step) : null,
          chip(m.journeyId + (m.version ? " · v" + m.version : "")),
          m.status
            ? chip(
                m.status,
                m.status === "failed" || m.status === "refused"
                  ? "red"
                  : "neutral",
              )
            : null,
          m.choice ? chip("Chose “" + m.choice + "”", "blue") : null,
          m.intent
            ? chip(
                "Sorted as " + (INTENTS[m.intent] || m.intent),
                m.intent === "emergency" ? "red" : "neutral",
              )
            : null,
          m.optOut
            ? chip(
                m.optOut === "opt_out" ? "Opted out" : "Opted back in",
                m.optOut === "opt_out" ? "red" : "green",
              )
            : null,
        ),
        out && m.text ? h("p", { class: "ws-ev-text" }, m.text) : null,
        !out && m.kind === "reply"
          ? h(
              "p",
              { class: "ws-hint" },
              "The patient's own words are not shown here.",
            )
          : null,
      ),
    );
  }
  // --- am-journey-gaps --- an opt-out the patient gave on a call (Flow 3.3): preview, then confirm
  function optOutSection(ctx, ref) {
    const state = h("div", { aria: { live: "polite" } }, ui.loading());
    const out = h("p", { class: "ws-hint", role: "status" });
    const btn = ui.button("Record an opt-out from a call", () => record(), {
      data: { wsOp: "call-opt-out" },
    });
    btn.disabled = true;
    async function load() {
      const r = await api
        .optOuts(ref)
        .catch((e) => ({ ok: false, message: e?.message }));
      if (!ctx.live()) return;
      if (!r?.ok) {
        state.replaceChildren(ui.unknown(r?.message || "not available"));
        return;
      }
      state.replaceChildren(
        r.optedOut
          ? chip(
              "Opted out" +
                (r.since ? " " + ui.fmtTime(r.since, api.today()) : ""),
              "red",
            )
          : chip("Not opted out", "green"),
      );
      btn.disabled = !!r.optedOut;
      out.textContent = r.optedOut
        ? "Only the patient's own message can opt them back in."
        : "";
    }
    async function record() {
      const r = await api.previewCallOptOut(ref);
      if (!ctx.live()) return;
      if (!r?.ok) {
        out.textContent = r?.message || "Not recorded.";
        return;
      }
      const key = newKey();
      const saved = await ui.confirmPreview({
        title: "Record the opt-out for patient " + shortRef(ref) + "?",
        preview: r,
        body: h(
          "p",
          { class: "ws-jeffect" },
          "The patient leaves every journey now" +
            (num(r.proposed?.closesJourneys)
              ? " (" +
                plural(r.proposed.closesJourneys, "open journey") +
                " closed as opted out)"
              : "") +
            " and is never messaged on the patient number again.",
        ),
        confirmLabel: "Record opt-out",
        onConfirm: () => api.confirm({ token: r.token, idempotencyKey: key }),
      });
      if (saved?.ok) {
        ui.toast("Opt-out recorded for patient " + shortRef(ref), "green");
        ctx.refresh();
      }
    }
    void load();
    return section(
      "Opt-out",
      "When the patient says on a call that they want no more messages, record it here. It is audited under the patient's ref.",
      state,
      h("div", { class: "ws-actionbar" }, btn),
      out,
    );
  }
  // --- end am-journey-gaps ---
  async function renderConversation(ctx) {
    const ref = ctx.id || "";
    const c = await api.conversation(ref);
    if (!ctx.live()) return;
    if (!c?.ok)
      return ctx.paint(
        ui.emptyState({
          title: "This conversation is not available.",
          detail: c?.message || "Not available.",
          action: ui.link("All journeys", "#ws/journeys", "ws-btn"),
        }),
      );
    ctx.setTitle("Conversation · patient " + shortRef(c.patientRef));
    ctx.paint(
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-j-cv-h" } },
        h(
          "h2",
          { class: "ws-card-h", id: "ws-j-cv-h" },
          "Journeys for this patient",
        ),
        h(
          "ul",
          { class: "ws-jchecks" },
          c.journeys.map((x) =>
            h(
              "li",
              null,
              canSee(ctx.me)
                ? ui.link(x.journeyId, "#ws/journey/" + x.journeyId)
                : x.journeyId,
              " ",
              chip(
                x.group === "holdout"
                  ? "Holdout"
                  : x.group === "test"
                    ? "Test"
                    : "Messaged",
              ),
              " ",
              x.closure
                ? chip(
                    "Ended: " + (CLOSURES[x.closure] || x.closure),
                    x.closure === "opted_out" ? "red" : "neutral",
                  )
                : chip("At " + (x.step || "—"), "blue"),
            ),
          ),
        ),
        h(
          "p",
          { class: "ws-hint" },
          "Patients appear by ref only. No name or number is kept on this page.",
        ),
      ),
      mayRecordOptOut(ctx.me) ? optOutSection(ctx, c.patientRef) : null, // am-journey-gaps
      section(
        "Messages",
        "Both directions, oldest first.",
        c.messages.length
          ? h(
              "ol",
              { class: "ws-thread ws-jthread" },
              c.messages.map((m) => message(m, api.today())),
            )
          : ui.emptyState({
              title: "No messages yet.",
              detail: "The first step has not been sent.",
            }),
      ),
    );
  }

  // ---- routes ------------------------------------------------------------------------------------------------------
  /** The sub-page of #ws/journey/<id>/<sub>: "results", "approve" or "". */
  const subOf = () =>
    (
      String(window.location.hash).split("?")[0].split("/")[3] || ""
    ).toLowerCase();
  ws.register("journeys", {
    title: "Journeys",
    allow: canSee,
    render: renderList,
  });
  ws.register("journey", {
    title: () =>
      subOf() === "results"
        ? "Results"
        : subOf() === "approve"
          ? "Approve journey"
          : "Journey",
    allow: canSee,
    render: (ctx) => {
      const sub = subOf();
      if (sub === "results") return renderResults(ctx);
      if (sub === "approve") return renderApprove(ctx);
      return renderJourney(ctx);
    },
  });
  ws.register("conversation", {
    title: "Conversation",
    allow: canRead,
    render: renderConversation,
  });

  /** Parts for the component gallery (ws-gallery.js, block am-journey-ui). */
  ws.journeyParts = {
    stateChip,
    rateCell,
    renderFlow,
    renderDiagram, // am-journey-gaps
    flowViews, // am-journey-gaps
    autoPauseBanner,
    resultsTable,
    emptyList,
    message,
    KEYS,
  };
})();
