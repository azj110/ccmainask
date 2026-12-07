/* global window, document, clearInterval, setInterval, setTimeout */
/*
 * Action workspace — the parts every workspace page is built from (lane am-workspace).
 * List row, status chip, date chip, evidence panel, thread, tree, columns, dialogs,
 * empty and unknown states, banner, undo toast, save state, command palette.
 *
 * Every node is built with createElement and textContent: no innerHTML, ever, so data can't
 * become markup. Later waves (worklist, journeys, conversations) reuse these parts.
 */
(function () {
  "use strict";

  // ---- DOM builder -----------------------------------------------------------------------------
  /**
   * h("button", { class: "x", onclick, aria: { label: "…" }, data: { id } }, "text", node, [more])
   * Strings become text nodes; null/false children are skipped.
   */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs)
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k === "aria")
          for (const [a, av] of Object.entries(v)) {
            if (av != null) el.setAttribute("aria-" + a, String(av));
          }
        else if (k === "data")
          for (const [a, av] of Object.entries(v)) {
            if (av != null) el.dataset[a] = String(av);
          }
        else if (k.startsWith("on") && typeof v === "function")
          el.addEventListener(k.slice(2), v);
        else if (k === "style" && typeof v === "object")
          Object.assign(el.style, v);
        else if (v === true) el.setAttribute(k, "");
        else el.setAttribute(k, String(v));
      }
    append(el, children);
    return el;
  }
  function append(el, children) {
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(
        c instanceof window.Node ? c : document.createTextNode(String(c)),
      );
    }
    return el;
  }
  const clear = (el) => {
    el.replaceChildren();
    return el;
  };

  // ---- icons (static SVG, no data) ---------------------------------------------------------------
  const SVG = "http://www.w3.org/2000/svg";
  const PATHS = {
    whatsapp:
      "M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Zm4.6 12.5c-.2.6-1.2 1.1-1.7 1.2-.4 0-1 .1-3-.7-2.5-1-4.1-3.6-4.2-3.8-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.3.5-.3.6-.3h.5c.2 0 .4 0 .6.4l.8 2c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.2 1.6 2 1.1 1 2 1.2 2.3 1.4.3.1.5.1.6-.1l.8-1c.2-.2.4-.2.6-.1l1.9.9c.3.1.4.2.5.3 0 .1 0 .7-.2 1.3Z",
    email: "M3 6h18v12H3z M3 6l9 7 9-7",
    website: "M3 5h18v11H3z M8 20h8 M12 16v4",
    claude:
      "M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z",
    system:
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M4.9 19.1 7 17 M17 7l2.1-2.1",
    check: "M5 12l5 5 9-10",
    alert: "M12 3l10 18H2z M12 10v5 M12 18v.5",
    chevron: "M9 6l6 6-6 6",
    search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z M16 16l5 5",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 7v5l3 2",
    file: "M6 3h8l4 4v14H6z M14 3v4h4",
  };
  function icon(name, label) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "ws-ico ws-ico-" + name);
    svg.setAttribute("focusable", "false");
    if (label) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", label);
    } else svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", PATHS[name] || "");
    svg.append(path);
    return svg;
  }

  // ---- words -----------------------------------------------------------------------------------
  const STATUS = {
    proposed: ["Waiting for answer", "blue"],
    accepted: ["Accepted", "neutral"],
    in_progress: ["In progress", "neutral"],
    done_claimed: ["Claimed done", "amber"],
    awaiting_data: ["Awaiting data", "amber"],
    landed: ["Landed", "green"],
    slipped: ["Slipped", "red"],
    closed: ["Closed", "grey"],
    escalated: ["Escalated", "red"],
    rejected: ["Rejected", "grey"],
    // --- am-actions-ux ---
    cancelled: ["Cancelled", "grey"],
    deleted: ["Deleted", "grey"],
    // --- end am-actions-ux ---
  };
  /** am-actions-ux: statuses with nothing left to do (date chips go quiet). */
  const FINISHED = ["closed", "landed", "rejected", "cancelled", "deleted"];
  const TYPES = {
    performance: "Performance",
    process: "Process",
    lead: "Leads",
    clinical: "Clinical",
    marketing: "Marketing",
    review: "Review",
  };
  const CHANNELS = {
    whatsapp: "on WhatsApp",
    email: "by email",
    website: "on the website",
    claude: "in Claude",
    system: "automatically",
  };
  const EVENT_VERBS = {
    created: "raised this",
    accepted: "accepted",
    edited: "edited",
    rejected: "rejected",
    child_added: "added a child action",
    comment: "commented",
    evidence: "added evidence",
    status: "updated the status",
    done_claimed: "claimed done",
    verified: "checked the data",
    confirmed_by_raiser: "confirmed it is done",
    rejected_by_raiser: "rejected the claim",
    reminder_sent: "sent a reminder",
    escalated: "escalated",
    closed: "closed",
    // --- am-actions-ux ---
    cancelled: "cancelled it",
    deleted: "deleted it",
    restored: "restored it",
    // --- end am-actions-ux ---
  };
  const ROLES = {
    "group-ceo": "Group CEO",
    "cluster-head": "Cluster Head",
    "review-owner": "Review owner",
    "unit-head": "Unit Head",
    marketing: "Marketing",
    "medical-director": "Medical Director",
    "clinical-lead": "Clinical lead",
    slm: "SLM",
    analyst: "Analyst",
    "prodigy-admin": "Prodigy admin",
  };
  const RULES = {
    conversion_drop_14d: "Conversion fell over 14 days",
    conversion_drop_30d: "Conversion fell over 30 days",
    slm_untouched_48h: "Leads untouched for 48 hours",
    compliance_gap_doctor: "Advice capture gap at a doctor",
    opd_wait_weekend: "Weekend OPD wait",
  };
  const humanRule = (r) => RULES[r] || String(r || "").replace(/[_.]/g, " ");

  // ---- dates -------------------------------------------------------------------------------------
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DOW_LONG = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  const MON = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const asDate = (day) => new Date(day + "T00:00:00Z");
  const daysBetween = (from, to) =>
    Math.round((asDate(to) - asDate(from)) / 86400000);
  /** "Thu 10 Dec" */
  function fmtDay(day) {
    if (!day) return "";
    const d = asDate(day);
    return (
      DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]
    );
  }
  function fmtLong(day) {
    const d = asDate(day);
    return (
      DOW_LONG[d.getUTCDay()] +
      " " +
      d.getUTCDate() +
      " " +
      MON[d.getUTCMonth()] +
      " " +
      d.getUTCFullYear()
    );
  }
  const IST = 330 * 60 * 1000;
  /** "today 08:40", "yesterday 18:20", "Thu 3 Dec 10:12" in IST. */
  function fmtTime(iso, today) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const ist = new Date(ms + IST).toISOString();
    const day = ist.slice(0, 10);
    const hm = ist.slice(11, 16);
    const diff = today ? daysBetween(day, today) : 99;
    if (diff === 0) return "today " + hm;
    if (diff === 1) return "yesterday " + hm;
    return fmtDay(day) + " " + hm;
  }
  /**
   * Relative chip text and tone for a due or check date (principle 6). Tones pass AA as text on
   * their own backgrounds (ws.css); the words carry the meaning, never the colour alone.
   */
  function relative(kind, day, today, done) {
    if (!day) return null;
    const n = daysBetween(today, day);
    if (kind === "check") {
      if (n < 0) return { text: "checked " + fmtDay(day), tone: "neutral" };
      if (n === 0) return { text: "check today", tone: "amber" };
      if (n === 1) return { text: "check tomorrow", tone: "neutral" };
      if (n < 7)
        return {
          text: "check " + DOW[asDate(day).getUTCDay()],
          tone: "neutral",
        };
      return { text: "check " + fmtDay(day), tone: "neutral" };
    }
    if (done) return { text: "was due " + fmtDay(day), tone: "grey" };
    if (n < 0)
      return {
        text: "overdue " + -n + " day" + (n === -1 ? "" : "s"),
        tone: "red",
      };
    if (n === 0) return { text: "due today", tone: "amber" };
    if (n === 1) return { text: "due tomorrow", tone: "amber" };
    if (n < 7) return { text: "due in " + n + " days", tone: "neutral" };
    return { text: "due " + fmtDay(day), tone: "neutral" };
  }
  function dateChip(kind, day, today, done) {
    const r = relative(kind, day, today, done);
    if (!r) return null;
    return h(
      "span",
      {
        class: "ws-chip ws-tone-" + r.tone,
        title:
          (kind === "check" ? "Check date: " : "Due date: ") + fmtLong(day),
      },
      kind === "check" ? icon("clock") : null,
      r.text,
    );
  }
  function statusChip(status) {
    const [label, tone] = STATUS[status] || [status, "neutral"];
    return h(
      "span",
      { class: "ws-chip ws-status ws-tone-" + tone, data: { status } },
      tone === "green" ? icon("check") : tone === "red" ? icon("alert") : null,
      label,
    );
  }
  const typeTag = (type) =>
    h("span", { class: "ws-type ws-type-" + type }, TYPES[type] || type);
  const verificationChip = (a) =>
    h(
      "span",
      { class: "ws-chip ws-tone-neutral" },
      a.verification === "data" ? "Checked on data" : "Raiser confirms",
    );
  function avatar(name) {
    const initials = String(name || "?")
      .replace(/^Dr\.?\s+/, "")
      .split(/\s+/)
      .map((w) => w[0] || "")
      .join("")
      .slice(0, 2)
      .toUpperCase();
    return h(
      "span",
      { class: "ws-avatar", aria: { hidden: "true" } },
      initials,
    );
  }
  const personTag = (name, sub) =>
    h(
      "span",
      { class: "ws-person" },
      avatar(name),
      h(
        "span",
        null,
        name,
        sub ? h("span", { class: "ws-sub" }, " · " + sub) : null,
      ),
    );

  // ---- honest states -----------------------------------------------------------------------------
  /** Unknown is "Not available" plus a reason, never 0 (principle 8). */
  function unknown(reason) {
    return h(
      "span",
      { class: "ws-na" },
      h("b", null, "Not available"),
      reason
        ? h(
            "span",
            null,
            " — " + String(reason).replace(/^Not available:?\s*/i, ""),
          )
        : null,
    );
  }
  function emptyState({ title, detail, action }) {
    return h(
      "div",
      { class: "ws-empty" },
      h("p", { class: "ws-empty-t" }, title),
      detail ? h("p", { class: "ws-empty-d" }, detail) : null,
      action || null,
    );
  }
  function banner({ tone = "amber", title, text, action }) {
    return h(
      "div",
      {
        class: "ws-banner ws-tone-" + tone,
        role: tone === "red" ? "alert" : "status",
      },
      icon(tone === "green" ? "check" : "alert"),
      h("div", null, title ? h("b", null, title + " ") : null, text),
      action || null,
    );
  }
  function loading(text = "Loading…") {
    return h("p", { class: "ws-loading", role: "status" }, text);
  }
  function errorState(message, retry) {
    return h(
      "div",
      { class: "ws-empty ws-error", role: "alert" },
      h("p", { class: "ws-empty-t" }, "This could not be loaded."),
      h(
        "p",
        { class: "ws-empty-d" },
        message || "Check your connection and try again.",
      ),
      retry
        ? h(
            "button",
            { type: "button", class: "ws-btn", onclick: retry },
            "Try again",
          )
        : null,
    );
  }

  // ---- buttons -------------------------------------------------------------------------------------
  function button(label, onclick, opts = {}) {
    return h(
      "button",
      {
        type: "button",
        class:
          "ws-btn" +
          (opts.primary ? " ws-btn-primary" : "") +
          (opts.danger ? " ws-btn-danger" : "") +
          (opts.small ? " ws-btn-sm" : "") +
          (opts.class ? " " + opts.class : ""),
        onclick,
        disabled: opts.disabled || null,
        title: opts.title || null,
        aria: {
          label: opts.ariaLabel || null,
          keyshortcuts: opts.keys || null,
        },
        data: opts.data || null,
      },
      label,
    );
  }
  const link = (label, href, cls) =>
    h("a", { href, class: cls || "ws-link" }, label);

  // ---- list row ----------------------------------------------------------------------------------------
  /**
   * One line per action with one primary button (principle 1).
   * opts: { names, units, today, primary: {label, run, keys}, secondary: [{label, run}],
   *         select: { checked, onChange }, selectFor(a) → select or null, showOwner, showStatus }
   */
  function listRow(a, opts) {
    // am-actions-ux: selectFor(a) gives each row its own checkbox state (board bulk actions).
    if (!opts.select && opts.selectFor)
      opts = { ...opts, select: opts.selectFor(a) };
    const names = opts.names || {};
    const done = FINISHED.includes(a.status); // am-actions-ux
    const unitLabel = opts.units?.[a.unitKey] || a.unitKey;
    const titleId = "ws-row-" + a.actionId;
    const row = h(
      "li",
      {
        class: "ws-row" + (opts.select?.checked ? " is-selected" : ""),
        tabindex: "-1",
        data: { wsRow: a.actionId },
        aria: { labelledby: titleId },
      },
      opts.select
        ? h("input", {
            type: "checkbox",
            class: "ws-check",
            checked: opts.select.checked || null,
            aria: { label: "Select " + a.title },
            onchange: (e) => opts.select.onChange(e.target.checked),
          })
        : null,
      h(
        "div",
        { class: "ws-row-main" },
        h(
          "div",
          { class: "ws-row-title" },
          typeTag(a.type),
          h(
            "a",
            {
              id: titleId,
              href: "#ws/action/" + a.actionId,
              class: "ws-row-link",
            },
            a.title,
          ),
        ),
        h(
          "div",
          { class: "ws-row-meta" },
          opts.showStatus !== false ? statusChip(a.status) : null,
          dateChip("due", a.dueDate, opts.today, done),
          a.checkDate && !done
            ? dateChip("check", a.checkDate, opts.today)
            : null,
          h("span", { class: "ws-meta" }, unitLabel),
          a.target?.kind === "unit" && a.target.key === a.unitKey
            ? null
            : h("span", { class: "ws-meta" }, a.target?.label),
          opts.showOwner !== false
            ? h(
                "span",
                { class: "ws-meta" },
                "Owner " +
                  (a.ownerId === (opts.meId ?? window.OCTA_WS?.me?.()?.userId)
                    ? "you"
                    : names[a.ownerId] || "unknown"),
              )
            : null,
          a.blocked?.claim_done && a.allowed?.includes("claim_done")
            ? h(
                "span",
                { class: "ws-meta" },
                "Claim waits: " + a.blocked.claim_done.replace(/ first\.$/, ""),
              )
            : null,
          a.raisedBy === "system:detection" && a.source
            ? h(
                "span",
                { class: "ws-meta" },
                "From the data · " + humanRule(a.source.rule),
              )
            : null,
        ),
      ),
      h(
        "div",
        { class: "ws-row-actions" },
        opts.buttons || null,
        opts.primary
          ? button(opts.primary.label, opts.primary.run, {
              primary: true,
              small: true,
              keys: opts.primary.keys,
              ariaLabel: opts.primary.label + ": " + a.title,
              data: { wsPrimary: "1" },
            })
          : null,
        (opts.secondary || []).map((s) =>
          button(s.label, s.run, {
            small: true,
            keys: s.keys,
            ariaLabel: s.label + ": " + a.title,
            data: s.data,
          }),
        ),
      ),
    );
    return row;
  }

  // ---- roll-up, tree, columns --------------------------------------------------------------------------
  /** "3 of 5 done, 1 slipped" over the direct children. */
  function rollup(children) {
    if (!children.length) return null;
    const done = children.filter((c) =>
      ["landed", "closed"].includes(c.status),
    ).length;
    const slipped = children.filter((c) =>
      ["slipped", "escalated"].includes(c.status),
    ).length;
    const live = children.filter(
      (c) => !["rejected", "cancelled", "deleted"].includes(c.status), // am-actions-ux
    ).length;
    return (
      done +
      " of " +
      live +
      " done" +
      (slipped ? ", " + slipped + " off track" : "")
    );
  }
  /**
   * Parent → children as nested lists with disclosure buttons (principle 5).
   * opts: { names, units, today, expanded: Set, onToggle(id) }
   */
  function tree(actions, opts) {
    const ids = new Set(actions.map((a) => a.actionId));
    const kids = new Map();
    for (const a of actions) {
      const key = a.parentId && ids.has(a.parentId) ? a.parentId : "__root";
      if (!kids.has(key)) kids.set(key, []);
      kids.get(key).push(a);
    }
    const level = (key, depth) => {
      const list = kids.get(key) || [];
      if (!list.length) return null;
      return h(
        "ul",
        { class: "ws-tree" + (depth ? " ws-tree-sub" : "") },
        list.map((a) => {
          const children = kids.get(a.actionId) || [];
          const open = opts.expanded.has(a.actionId);
          const roll = rollup(children);
          const row = listRow(a, { ...opts, showStatus: true });
          row.classList.add("ws-tree-row");
          row.style.setProperty("--depth", String(depth));
          const toggle = children.length
            ? h(
                "button",
                {
                  type: "button",
                  class: "ws-disclose",
                  aria: {
                    expanded: String(open),
                    label:
                      (open ? "Hide " : "Show ") +
                      children.length +
                      " child actions of " +
                      a.title,
                  },
                  onclick: () => opts.onToggle(a.actionId),
                },
                icon("chevron"),
              )
            : h("span", { class: "ws-disclose-pad", aria: { hidden: "true" } });
          row.prepend(toggle);
          if (roll)
            row
              .querySelector(".ws-row-meta")
              .append(h("span", { class: "ws-rollup" }, roll));
          return h(
            "li",
            { class: "ws-tree-item" },
            h("ul", { class: "ws-rows ws-rows-flat" }, row),
            open ? level(a.actionId, depth + 1) : null,
          );
        }),
      );
    };
    return (
      level("__root", 0) ||
      emptyState({ title: "No actions match these filters." })
    );
  }
  const COLUMNS = [
    ["Waiting for answer", ["proposed"]],
    ["Accepted and in progress", ["accepted", "in_progress"]],
    ["Claimed or checking", ["done_claimed", "awaiting_data"]],
    ["Off track", ["slipped", "escalated"]],
    ["Done or stopped", ["landed", "closed", "cancelled"]], // am-actions-ux
  ];
  function columns(actions, opts) {
    return h(
      "div",
      { class: "ws-cols" },
      COLUMNS.map(([title, statuses]) => {
        const list = actions.filter((a) => statuses.includes(a.status));
        const headId = "ws-col-" + statuses[0];
        return h(
          "section",
          { class: "ws-col", aria: { labelledby: headId } },
          h(
            "h3",
            { id: headId, class: "ws-col-h" },
            title,
            h("span", { class: "ws-count" }, String(list.length)),
          ),
          list.length
            ? h(
                "ul",
                { class: "ws-rows ws-col-rows" },
                list.map((a) =>
                  listRow(a, { ...opts, showStatus: statuses.length > 1 }),
                ),
              )
            : h("p", { class: "ws-col-empty" }, "None"),
        );
      }),
    );
  }

  // ---- evidence ------------------------------------------------------------------------------------
  /**
   * Baseline, target, measured, the rule that fired and the settings version (principle 3). Every
   * number opens the Command Center page it comes from. Unknown reads "Not available" + reason.
   */
  function evidencePanel(a, opts) {
    const measures = opts.measures || {};
    const m = a.metric;
    const meta = m ? measures[m.measure] : null;
    const fmt = (v) => (v == null ? null : v + (meta?.unit || ""));
    const numberLink = (v) =>
      meta?.view
        ? h(
            "button",
            {
              type: "button",
              class: "ws-num",
              title: "Open " + meta.label + " in Command Center",
              onclick: () => opts.openView?.(meta.view),
            },
            fmt(v),
          )
        : h("span", { class: "ws-num" }, fmt(v));
    const rows = [];
    if (m) {
      rows.push(["Measure", meta?.label || m.measure]);
      rows.push([
        "Baseline",
        m.baseline == null
          ? unknown("no baseline was recorded when it was raised")
          : numberLink(m.baseline),
      ]);
      rows.push([
        "Target",
        m.target == null ? unknown("no target set") : numberLink(m.target),
      ]);
      let measured;
      if (m.measured != null && opts.dataDay?.complete !== false)
        measured = numberLink(m.measured);
      else if (opts.dataDay && opts.dataDay.complete === false)
        measured = unknown(
          (opts.unitLabel || a.unitKey) +
            "'s data for " +
            fmtDay(opts.dataDay.day) +
            " is incomplete (" +
            opts.dataDay.reason +
            "). Verification waits for a complete day.",
        );
      else if (a.status === "awaiting_data")
        measured = unknown(
          "the 90-day window is not mature yet; leading indicators are reported in its place",
        );
      else
        measured = unknown(
          a.checkDate
            ? "measured on the check date, " + fmtDay(a.checkDate)
            : "no check date set",
        );
      rows.push(["Measured", measured]);
    } else {
      rows.push([
        "How it is checked",
        "The raiser confirms from the evidence the owner sends. The data can't show this one.",
      ]);
    }
    if (a.source) {
      rows.push(["Rule that fired", humanRule(a.source.rule)]);
      rows.push(["Settings version", "v" + a.source.settingsVersion]);
    }
    for (const e of a.evidence || [])
      rows.push([
        e.label,
        meta?.view
          ? h(
              "button",
              {
                type: "button",
                class: "ws-num",
                title: "Open " + meta.label + " in Command Center",
                onclick: () => opts.openView?.(meta.view),
              },
              e.value,
            )
          : e.value,
      ]);
    return h(
      "section",
      { class: "ws-card ws-evidence", aria: { labelledby: "ws-ev-h" } },
      h("h2", { class: "ws-card-h", id: "ws-ev-h" }, "Evidence"),
      opts.dataDay &&
        opts.dataDay.complete === false &&
        a.verification === "data"
        ? banner({
            tone: "amber",
            title: "Incomplete data day.",
            text:
              "Verification is on hold for " +
              (opts.unitLabel || a.unitKey) +
              " until the feeds are complete.",
          })
        : null,
      h(
        "dl",
        { class: "ws-dl" },
        rows.map(([k, v]) => [h("dt", null, k), h("dd", null, v)]),
      ),
    );
  }

  // ---- thread ------------------------------------------------------------------------------------------
  /** Text with @mentions marked, built as text nodes. */
  function mentionText(text, mentionNames) {
    const out = h("p", { class: "ws-ev-text" });
    if (!mentionNames.length) return append(out, [text]);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
      "(@(?:" + mentionNames.map(esc).join("|") + "))",
      "g",
    );
    for (const part of String(text).split(re))
      out.append(
        part.startsWith("@") && mentionNames.includes(part.slice(1))
          ? h("span", { class: "ws-mention" }, part)
          : document.createTextNode(part),
      );
    return out;
  }
  function changeText(e, names, measures) {
    const parts = [];
    const b = e.before || {};
    const a = e.after || {};
    if (a.status && b.status && a.status !== b.status)
      parts.push(
        (STATUS[b.status]?.[0] || b.status) +
          " → " +
          (STATUS[a.status]?.[0] || a.status),
      );
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate)
      parts.push("due " + fmtDay(b.dueDate) + " → " + fmtDay(a.dueDate));
    if (a.ownerId && b.ownerId)
      parts.push(
        "owner " +
          (names[b.ownerId] || "?") +
          " → " +
          (names[a.ownerId] || "?"),
      );
    if (a.metric && b.metric && a.metric.target !== b.metric.target) {
      const u = measures?.[a.metric.measure]?.unit || "";
      parts.push("target " + b.metric.target + u + " → " + a.metric.target + u);
    }
    // --- am-actions-ux --- every field an edit can change shows old → new
    if (a.metric && b.metric && a.metric.measure !== b.metric.measure)
      parts.push(
        "measure " +
          (measures?.[b.metric.measure]?.label || b.metric.measure) +
          " → " +
          (measures?.[a.metric.measure]?.label || a.metric.measure),
      );
    if (a.title && b.title && a.title !== b.title)
      parts.push("title “" + b.title + "” → “" + a.title + "”");
    if (a.expectedResult && b.expectedResult)
      parts.push("what done looks like changed");
    if ("checkDate" in a && "checkDate" in b && a.checkDate !== b.checkDate)
      parts.push(
        "check " +
          (b.checkDate ? fmtDay(b.checkDate) : "none") +
          " → " +
          (a.checkDate ? fmtDay(a.checkDate) : "none"),
      );
    if (a.target && b.target && a.target.key !== b.target.key)
      parts.push("about " + b.target.label + " → " + a.target.label);
    // --- end am-actions-ux ---
    return parts.join(" · ");
  }
  const FILE_KIND = { pdf: "PDF", png: "image", jpg: "image" }; // am-actions-ux
  function thread(events, opts) {
    const names = opts.names || {};
    const reasons = Object.fromEntries(opts.reasons || []);
    const mentionNames = (opts.mentionable || []).map((p) => p.name);
    if (!events.length)
      return emptyState({
        title: "Nothing here yet.",
        detail:
          "Comments, WhatsApp and email replies and system events will appear in this thread.",
      });
    return h(
      "ol",
      { class: "ws-thread" },
      events.map((e) => {
        const who =
          names[e.actor] ||
          (e.actor?.startsWith("system:") ? "System" : "Former user");
        const ch = e.channel || "system";
        const change = changeText(e, names, opts.measures);
        return h(
          "li",
          { class: "ws-ev ws-ev-" + e.kind },
          h(
            "span",
            { class: "ws-ev-ch ws-ch-" + ch },
            icon(ch === "system" ? "system" : ch, CHANNELS[ch] || ch),
          ),
          h(
            "div",
            { class: "ws-ev-body" },
            h(
              "p",
              { class: "ws-ev-head" },
              h("b", null, who),
              " " + (EVENT_VERBS[e.kind] || e.kind) + " ",
              h("span", { class: "ws-sub" }, CHANNELS[ch] || ""),
              h(
                "time",
                { class: "ws-ev-time", datetime: e.at },
                fmtTime(e.at, opts.today),
              ),
            ),
            e.reason
              ? h(
                  "p",
                  { class: "ws-ev-reason" },
                  "Reason: " + (reasons[e.reason] || e.reason),
                )
              : null,
            e.text ? mentionText(e.text, mentionNames) : null,
            change ? h("p", { class: "ws-ev-change" }, change) : null,
            e.attachmentKey
              ? h(
                  "p",
                  { class: "ws-ev-file" },
                  icon("file"),
                  // am-actions-ux: a stored file downloads from the action (never an outside link)
                  opts.fileUrl
                    ? h(
                        "a",
                        {
                          href: opts.fileUrl(e.attachmentKey),
                          download: "",
                          class: "ws-file-link",
                        },
                        "Download the " +
                          (FILE_KIND[e.attachmentKey.split(".").pop()] ||
                            "file"),
                      )
                    : "File stored: " + e.attachmentKey.split("/").pop(),
                )
              : null,
          ),
        );
      }),
    );
  }
  /**
   * Comment box with @mentions limited to people in the action's scope (principle 4).
   * onSubmit(text, mentionIds) → Promise<boolean saved>.
   */
  function composer({
    mentionable = [],
    onSubmit,
    label = "Add to the thread",
  }) {
    const id = "ws-compose-" + Math.random().toString(36).slice(2, 8);
    const listId = id + "-list";
    const area = h("textarea", {
      id,
      class: "ws-input ws-textarea",
      rows: "3",
      maxlength: "2000",
      placeholder: "Write an update. Type @ to mention someone in this unit.",
      aria: { autocomplete: "list", controls: listId },
    });
    const list = h("ul", {
      id: listId,
      class: "ws-suggest",
      role: "listbox",
      hidden: true,
      aria: { label: "People you can mention" },
    });
    const status = h("span", { class: "ws-sub", role: "status" });
    let matches = [];
    let active = 0;
    const query = () => {
      const upto = area.value.slice(0, area.selectionStart);
      const m = upto.match(/@([\w .]{0,30})$/);
      return m ? m[1] : null;
    };
    const close = () => {
      list.hidden = true;
      area.removeAttribute("aria-activedescendant");
    };
    const pick = (p) => {
      const pos = area.selectionStart;
      const upto = area.value
        .slice(0, pos)
        .replace(/@([\w .]{0,30})$/, "@" + p.name + " ");
      area.value = upto + area.value.slice(pos);
      area.selectionStart = area.selectionEnd = upto.length;
      close();
      area.focus();
    };
    const draw = () => {
      clear(list);
      matches.forEach((p, i) =>
        list.append(
          h(
            "li",
            {
              id: listId + "-" + i,
              role: "option",
              class: "ws-suggest-item",
              aria: { selected: String(i === active) },
              onmousedown: (e) => {
                e.preventDefault();
                pick(p);
              },
            },
            avatar(p.name),
            p.name,
          ),
        ),
      );
      list.hidden = !matches.length;
      if (matches.length)
        area.setAttribute("aria-activedescendant", listId + "-" + active);
    };
    area.addEventListener("input", () => {
      const q = query();
      if (q == null) return close();
      matches = mentionable
        .filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()))
        .slice(0, 6);
      active = 0;
      draw();
    });
    area.addEventListener("keydown", (e) => {
      if (list.hidden) {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          send();
        }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active =
          (active + (e.key === "ArrowDown" ? 1 : matches.length - 1)) %
          matches.length;
        draw();
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(matches[active]);
      } else if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    });
    area.addEventListener("blur", () => setTimeout(close, 100));
    const sendBtn = button("Post", () => send(), {
      primary: true,
      small: true,
    });
    async function send() {
      const text = area.value.trim();
      if (!text) {
        status.textContent = "Write something first.";
        return;
      }
      const mentions = mentionable
        .filter((p) => text.includes("@" + p.name))
        .map((p) => p.userId);
      sendBtn.disabled = true;
      status.textContent = "Posting…";
      const ok = await onSubmit(text, mentions);
      sendBtn.disabled = false;
      if (ok) {
        area.value = "";
        status.textContent = "Posted.";
      } else status.textContent = "Not posted.";
    }
    return h(
      "div",
      { class: "ws-composer" },
      h("label", { for: id, class: "ws-label" }, label),
      h("div", { class: "ws-suggest-wrap" }, area, list),
      h(
        "div",
        { class: "ws-composer-foot" },
        h(
          "span",
          { class: "ws-sub" },
          "Ctrl+Enter to post · seen by people in this unit",
        ),
        status,
        sendBtn,
      ),
    );
  }

  // ---- dialogs ---------------------------------------------------------------------------------------
  let dialogSeq = 0;
  /**
   * A native modal <dialog> (focus is trapped and Esc closes it). actions: [{ label, primary,
   * danger, run }]; run may return false (or a Promise of false) to keep the dialog open.
   */
  function openDialog({ title, describe, body, actions = [], wide, onClose }) {
    const n = ++dialogSeq;
    const titleId = "ws-dlg-t-" + n;
    const descId = describe ? "ws-dlg-d-" + n : null;
    const message = h("p", { class: "ws-dlg-msg", role: "alert" });
    const foot = h("div", { class: "ws-dlg-foot" });
    const dlg = h(
      "dialog",
      {
        class: "ws-dialog" + (wide ? " ws-dialog-wide" : ""),
        aria: { labelledby: titleId, describedby: descId },
      },
      h(
        "div",
        { class: "ws-dlg-hd" },
        h("h2", { id: titleId }, title),
        h(
          "button",
          {
            type: "button",
            class: "ws-dlg-x",
            aria: { label: "Close" },
            onclick: () => close(),
          },
          "✕",
        ),
      ),
      describe ? h("p", { id: descId, class: "ws-dlg-desc" }, describe) : null,
      h("div", { class: "ws-dlg-body" }, body || null),
      message,
      foot,
    );
    let closed = false;
    function close(value) {
      if (closed) return;
      closed = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      onClose?.(value);
    }
    for (const a of actions) {
      const b = button(
        a.label,
        async () => {
          message.textContent = "";
          for (const x of foot.querySelectorAll("button")) x.disabled = true;
          let keep;
          try {
            keep = await a.run?.({ close, message, dialog: dlg });
          } catch (e) {
            message.textContent =
              e?.message || "Something went wrong. Try again.";
            keep = false;
          }
          for (const x of foot.querySelectorAll("button")) x.disabled = false;
          if (keep !== false) close(a.value ?? true);
        },
        { primary: a.primary, danger: a.danger },
      );
      foot.append(b);
    }
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      close(null);
    });
    document.body.append(dlg);
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
    const first =
      dlg.querySelector("input,select,textarea,[data-autofocus]") ||
      foot.querySelector(".ws-btn-primary");
    first?.focus();
    return { close, el: dlg, message };
  }
  /** Reason picker plus free text; resolves { reason, text } or null. */
  function reasonDialog({
    title,
    describe,
    reasons,
    confirmLabel = "Reject",
    requireText,
  }) {
    return new Promise((resolve) => {
      const name = "ws-reason-" + ++dialogSeq;
      const textId = name + "-text";
      const picks = h(
        "fieldset",
        { class: "ws-fieldset" },
        h("legend", { class: "ws-label" }, "Why?"),
        reasons.map(([value, label], i) =>
          h(
            "label",
            { class: "ws-radio" },
            h("input", {
              type: "radio",
              name,
              value,
              checked: i === 0 ? true : null,
            }),
            label,
          ),
        ),
      );
      const text = h("textarea", {
        id: textId,
        class: "ws-input ws-textarea",
        rows: "3",
        maxlength: "500",
      });
      let result = null;
      openDialog({
        title,
        describe,
        body: h(
          "div",
          null,
          picks,
          h(
            "label",
            { for: textId, class: "ws-label" },
            requireText ? "Say more (required)" : "Say more (optional)",
          ),
          text,
        ),
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: confirmLabel,
            primary: true,
            danger: true,
            run: ({ message }) => {
              const reason = picks.querySelector("input:checked")?.value;
              const t = text.value.trim();
              if ((requireText || reason === "other") && !t) {
                message.textContent = "Add a line saying why.";
                text.focus();
                return false;
              }
              result = { reason, text: t };
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  }
  /**
   * Preview → confirm (every write). Shows the warnings first, then what will be recorded.
   * onConfirm() → WriteResult; a failure stays in the dialog with its message.
   */
  function confirmPreview({
    title,
    preview,
    body,
    confirmLabel = "Confirm",
    onConfirm,
    onBack,
  }) {
    return new Promise((resolve) => {
      let result = null;
      openDialog({
        title,
        wide: true,
        describe: "Check it, then confirm. Nothing is recorded until you do.",
        body: h(
          "div",
          null,
          preview.warnings?.length
            ? h(
                "div",
                { class: "ws-warn", role: "alert" },
                h(
                  "b",
                  null,
                  preview.warnings.length === 1
                    ? "Before you confirm"
                    : preview.warnings.length + " things to check",
                ),
                h(
                  "ul",
                  null,
                  preview.warnings.map((w) => h("li", null, w)),
                ),
              )
            : null,
          body,
        ),
        actions: [
          {
            label: "Back to edit",
            run: () => {
              onBack?.();
              return true;
            },
          },
          {
            label: confirmLabel,
            primary: true,
            run: async ({ message }) => {
              const r = await onConfirm();
              if (!r?.ok) {
                message.textContent = r?.message || "Not saved.";
                return false;
              }
              result = r;
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  }

  // ---- toast with undo, save state ---------------------------------------------------------------------
  function toastRegion() {
    let region = document.getElementById("ws-toasts");
    if (!region) {
      region = h("div", {
        id: "ws-toasts",
        class: "ws-toasts",
        role: "status",
        aria: { live: "polite" },
      });
      document.body.append(region);
    }
    return region;
  }
  /** A plain notice that fades after a few seconds. */
  function toast(text, tone = "neutral") {
    const t = h(
      "div",
      { class: "ws-toast ws-tone-" + tone },
      h("span", null, text),
    );
    toastRegion().append(t);
    setTimeout(() => t.remove(), 5000);
    return t;
  }
  /**
   * "Accepted · Undo (10)". onCommit runs when the time is up (or flush() is called); onUndo when
   * the button is pressed. Returns { flush, cancel }.
   */
  function undoToast({ text, seconds = 10, onUndo, onCommit }) {
    let left = seconds;
    let done = false;
    const count = h(
      "span",
      { class: "ws-count-down", aria: { hidden: "true" } },
      String(left),
    );
    const undo = h(
      "button",
      {
        type: "button",
        class: "ws-btn ws-btn-sm ws-btn-inverse",
        aria: { keyshortcuts: "Control+Z" },
      },
      "Undo ",
      count,
    );
    const t = h(
      "div",
      { class: "ws-toast ws-toast-undo" },
      h("span", null, text),
      undo,
    );
    toastRegion().append(t);
    const timer = setInterval(() => {
      left -= 1;
      count.textContent = String(left);
      if (left <= 0) flush();
    }, 1000);
    function finish() {
      done = true;
      clearInterval(timer);
      t.remove();
    }
    function flush() {
      if (done) return;
      finish();
      onCommit?.();
    }
    function cancel() {
      if (done) return;
      finish();
      onUndo?.();
      toast("Undone.");
    }
    undo.addEventListener("click", cancel);
    return { flush, cancel, el: t };
  }
  /** "Saved" / "Saving…" / "Not saved: …" / "Changed by X · Reload" (principle 11). */
  function saveState(el, state, detail) {
    clear(el);
    el.className = "ws-save ws-save-" + state;
    el.setAttribute("role", "status");
    if (state === "saving") el.append("Saving…");
    else if (state === "saved") el.append(icon("check"), "Saved");
    else if (state === "error")
      el.append(
        icon("alert"),
        "Not saved: " + (detail?.message || "try again"),
      );
    else if (state === "changed")
      el.append(
        icon("alert"),
        (detail?.message || "Changed by someone else") + " ",
        button("Reload", detail?.onReload, { small: true }),
      );
    else if (state === "version") el.append("Version " + detail?.version);
    return el;
  }

  // ---- form fields -------------------------------------------------------------------------------------
  let fieldSeq = 0;
  /** A labelled field with an error slot wired through aria-describedby. */
  function field(label, control, hint) {
    const id = control.id || "ws-f-" + ++fieldSeq;
    control.id = id;
    const err = h("p", { class: "ws-field-err", id: id + "-err" });
    const hintEl = hint
      ? h("p", { class: "ws-hint", id: id + "-hint" }, hint)
      : null;
    control.setAttribute(
      "aria-describedby",
      (hint ? id + "-hint " : "") + id + "-err",
    );
    const wrap = h(
      "div",
      { class: "ws-field" },
      h("label", { for: id, class: "ws-label" }, label),
      control,
      hintEl,
      err,
    );
    wrap.setError = (text) => {
      err.textContent = text || "";
      if (text) control.setAttribute("aria-invalid", "true");
      else control.removeAttribute("aria-invalid");
    };
    return wrap;
  }
  function select(options, value, attrs = {}) {
    return h(
      "select",
      { class: "ws-input", ...attrs },
      options.map(([v, label]) =>
        h(
          "option",
          {
            value: v,
            selected: String(v) === String(value ?? "") ? true : null,
          },
          label,
        ),
      ),
    );
  }
  function segmented(label, options, value, onChange) {
    return h(
      "div",
      { class: "ws-seg", role: "group", aria: { label } },
      options.map(([v, text]) =>
        h(
          "button",
          {
            type: "button",
            class: v === value ? "on" : null,
            aria: { pressed: String(v === value) },
            onclick: () => onChange(v),
          },
          text,
        ),
      ),
    );
  }

  // ---- command palette and shortcut help ---------------------------------------------------------------
  /** Ctrl+K. items: [{ label, hint, group, run }]. Arrow keys move, Enter runs, Esc closes. */
  function palette(items) {
    const input = h("input", {
      type: "text",
      class: "ws-input ws-palette-input",
      role: "combobox",
      placeholder: "Go to a page or an action…",
      aria: {
        label: "Search pages and actions",
        expanded: "true",
        controls: "ws-palette-list",
        autocomplete: "list",
      },
      autocomplete: "off",
    });
    const list = h("ul", {
      id: "ws-palette-list",
      class: "ws-palette-list",
      role: "listbox",
      aria: { label: "Results" },
    });
    let shown = [];
    let active = 0;
    let dlg;
    const score = (item, q) => {
      const text = (item.label + " " + (item.hint || "")).toLowerCase();
      if (!q) return 1;
      if (text.includes(q)) return 2 + (text.startsWith(q) ? 1 : 0);
      let i = 0;
      for (const c of text) if (c === q[i]) i++;
      return i === q.length ? 1 : 0;
    };
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      shown = items
        .map((it) => [it, score(it, q)])
        .filter(([, s]) => s > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([it]) => it);
      active = Math.min(active, Math.max(shown.length - 1, 0));
      clear(list);
      shown.forEach((it, i) =>
        list.append(
          h(
            "li",
            {
              id: "ws-pal-" + i,
              role: "option",
              class: "ws-palette-item",
              aria: { selected: String(i === active) },
              onmousedown: (e) => {
                e.preventDefault();
                run(it);
              },
            },
            h("span", { class: "ws-pal-group" }, it.group || ""),
            h("span", { class: "ws-pal-label" }, it.label),
            it.hint ? h("span", { class: "ws-sub" }, it.hint) : null,
          ),
        ),
      );
      if (!shown.length)
        list.append(h("li", { class: "ws-palette-none" }, "Nothing matches."));
      if (shown.length)
        input.setAttribute("aria-activedescendant", "ws-pal-" + active);
      else input.removeAttribute("aria-activedescendant");
    };
    const run = (it) => {
      dlg.close();
      it.run();
    };
    input.addEventListener("input", () => {
      active = 0;
      draw();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!shown.length) return;
        active =
          (active + (e.key === "ArrowDown" ? 1 : shown.length - 1)) %
          shown.length;
        draw();
        document
          .getElementById("ws-pal-" + active)
          ?.scrollIntoView?.({ block: "nearest" });
      } else if (e.key === "Enter" && shown[active]) {
        e.preventDefault();
        run(shown[active]);
      }
    });
    dlg = openDialog({
      title: "Go to",
      body: h("div", { class: "ws-palette" }, input, list),
      wide: true,
    });
    dlg.el.classList.add("ws-palette-dlg");
    draw();
    input.focus();
    return dlg;
  }
  const SHORTCUTS = [
    ["Ctrl+K", "Open the command palette"],
    ["/", "Search (board) or open the palette"],
    ["j / k", "Next / previous row"],
    ["Enter", "Open the selected row"],
    ["a", "Accept the selected proposal"],
    ["r", "Reject the selected proposal"],
    ["x", "Select the row for bulk accept"],
    ["Ctrl+Z", "Undo the last action (10 seconds)"],
    ["g then d / b / r", "Go to My day / Board / Review pack"],
    ["?", "Show these shortcuts"],
  ];
  function shortcutsHelp() {
    return openDialog({
      title: "Keyboard shortcuts",
      body: h(
        "dl",
        { class: "ws-keys" },
        SHORTCUTS.map(([k, d]) => [
          h("dt", null, h("kbd", null, k)),
          h("dd", null, d),
        ]),
      ),
      actions: [{ label: "Close", primary: true, run: () => true }],
    });
  }

  window.OCTA_WS_UI = {
    h,
    append,
    clear,
    icon,
    button,
    link,
    statusChip,
    dateChip,
    relative,
    typeTag,
    verificationChip,
    avatar,
    personTag,
    unknown,
    emptyState,
    banner,
    loading,
    errorState,
    listRow,
    rollup,
    tree,
    columns,
    evidencePanel,
    thread,
    composer,
    openDialog,
    reasonDialog,
    confirmPreview,
    toast,
    undoToast,
    saveState,
    field,
    select,
    segmented,
    palette,
    shortcutsHelp,
    fmtDay,
    fmtLong,
    fmtTime,
    daysBetween,
    humanRule,
    STATUS,
    FINISHED, // am-actions-ux
    TYPES,
    ROLES,
    CHANNELS,
    COLUMNS,
    SHORTCUTS,
  };
})();
