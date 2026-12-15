/* global window */
/*
 * Action workspace — the SLM worklist pages (lane am-worklist-ui; docs/action-mcp/02-prd-phase-2.md Goal 10).
 *
 *   #ws/worklist                         My worklist (SLM): today's ranked leads, a reply per lead, what the
 *                                        CRM confirmed, carried-over leads, past days
 *   #ws/worklist-unit?unit=&day=         Unit worklist (Unit Head and above): every SLM's list, sent / opened /
 *                                        answered, leads not worked, SLMs silent, send again, reassign
 *
 * A lead is shown by its CRM lead id, department, doctor, advised service and days since contact: never a
 * patient name or phone (PRD principle). Replies go through the same reply sink as WhatsApp, with channel
 * `website`, after the 10-second undo; a send previews first and goes only on confirm; a reassign is a CRM
 * change previewed and confirmed through the CRM adapter. Built with ws-ui.js parts (no innerHTML).
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  // The server's role lists (action/worklist/read.ts UNIT_VIEW_ROLES; ops.ts SEND_ROLES).
  const UNIT_ROLES = [
    "group-ceo",
    "cluster-head",
    "review-owner",
    "unit-head",
    "prodigy-admin",
    "analyst",
  ];
  const isSlm = (me) => me?.role === "slm";
  const canSeeUnit = (me) => UNIT_ROLES.includes(me?.role);
  const canAct = (me) => !!me?.isLeader;

  const CODES = {
    done: "Done",
    not_reachable: "Not reachable",
    lost: "Lost",
    call_back: "Call back",
  };
  const ANSWERABLE = ["queued", "sent", "replied", "not_verified", "escalated"];
  const NOT_WORKED = ["queued", "sent", "escalated", "not_verified"];

  const chip = (text, tone, title) =>
    h(
      "span",
      { class: "ws-chip ws-tone-" + (tone || "neutral"), title: title || null },
      text,
    );
  const contact = (d) =>
    d == null
      ? "Never contacted"
      : d === 0
        ? "Contacted today"
        : d + (d === 1 ? " day" : " days") + " since contact";
  const time = (iso) => (iso ? ui.fmtTime(iso, api.today()) : "");
  const key = () =>
    "wl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /** A table in a keyboard-reachable scroll box, so it scrolls on a phone (WCAG 2.1.1). */
  function tbl(label, head, rows) {
    return h(
      "div",
      {
        class: "ws-wscroll",
        tabindex: "0",
        role: "region",
        aria: { label },
      },
      h(
        "table",
        { class: "ws-table ws-wtable" },
        h("caption", { class: "ws-sr" }, label),
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            head.map((t) => h("th", { scope: "col" }, t)),
          ),
        ),
        h("tbody", null, rows),
      ),
    );
  }
  function tiles(label, list) {
    return h(
      "ul",
      { class: "ws-tiles ws-wtiles", aria: { label } },
      list.map(([n, t, hot]) =>
        h(
          "li",
          { class: "ws-tile" + (hot ? " has-items" : "") },
          h("span", { class: "ws-tile-n" }, String(n)),
          h("span", { class: "ws-tile-t" }, t),
        ),
      ),
    );
  }
  function section(id, title, help, ...body) {
    return h(
      "section",
      { class: "ws-sec", aria: { labelledby: id } },
      h(
        "div",
        { class: "ws-sec-head" },
        h("h2", { id }, title),
        help ? h("p", { class: "ws-sec-help" }, help) : null,
      ),
      ...body,
    );
  }

  // ---- My worklist --------------------------------------------------------------------------------------

  /** What the CRM says about a lead the SLM answered (US-2.9, 2.10). */
  function proofChip(it) {
    if (it.proof === "not_verified")
      return chip(
        "Done, but no CRM call or note",
        "red",
        "Back on your list: log the call or note in the CRM, then mark it done again.",
      );
    if (it.proof === "awaiting_crm") return chip("Waiting for the CRM", "blue");
    if (it.proof === "verified") return chip("Verified in the CRM", "green");
    return null;
  }
  function answerChip(it) {
    if (!it.code) return null;
    const extra =
      it.code === "call_back" && it.callbackOn
        ? " on " + ui.fmtDay(it.callbackOn)
        : it.code === "lost" && it.reason
          ? ": " + it.reason
          : "";
    return chip(
      CODES[it.code] +
        extra +
        (it.replyChannel ? " (" + it.replyChannel + ")" : ""),
      it.code === "done" ? "green" : it.code === "lost" ? "grey" : "amber",
    );
  }

  function lostDialog() {
    return new Promise((resolve) => {
      const text = h("textarea", {
        class: "ws-input ws-textarea",
        rows: "3",
        maxlength: "200",
      });
      const f = ui.field(
        "Why is the lead lost?",
        text,
        "Required. No patient names or numbers.",
      );
      let out = null;
      ui.openDialog({
        title: "Mark the lead lost",
        body: f,
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Mark lost",
            primary: true,
            run: () => {
              const t = text.value.trim();
              if (t.length < 3) {
                f.setError("Say why, in a few words.");
                text.focus();
                return false;
              }
              out = t;
              return true;
            },
          },
        ],
        onClose: () => resolve(out),
      });
    });
  }
  function callBackDialog(today) {
    return new Promise((resolve) => {
      const input = h("input", {
        type: "date",
        class: "ws-input",
        min: today,
        max: api.addDays(today, 90),
        value: api.addDays(today, 1),
      });
      const f = ui.field(
        "Call back on",
        input,
        "From today, up to 90 days ahead. The CRM follow-up date is set too.",
      );
      let out = null;
      ui.openDialog({
        title: "Call back later",
        body: f,
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Save date",
            primary: true,
            run: () => {
              const v = input.value;
              if (
                !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
                v < today ||
                v > api.addDays(today, 90)
              ) {
                f.setError("Pick a day from today, up to 90 days ahead.");
                input.focus();
                return false;
              }
              out = v;
              return true;
            },
          },
        ],
        onClose: () => resolve(out),
      });
    });
  }

  async function reply(ctx, it, code, row) {
    let reason;
    let callbackOn;
    if (code === "lost") {
      reason = await lostDialog();
      if (!reason) return;
    }
    if (code === "call_back") {
      callbackOn = await callBackDialog(ctx.today);
      if (!callbackOn) return;
    }
    ws.act({
      text: CODES[code] + ": CRM " + it.crmLeadId,
      optimistic: () => row.classList.add("is-pending"),
      revert: () => row.classList.remove("is-pending"),
      send: () =>
        api.worklistReply({
          itemId: it.id,
          code,
          ...(reason ? { reason } : {}),
          ...(callbackOn ? { callbackOn } : {}),
          expectedVersion: it.version,
        }),
      done: (r) => {
        if (r?.ok && ctx.live()) ctx.refresh();
      },
    });
  }

  function itemRow(ctx, it, day) {
    const row = h("li", { class: "ws-row ws-wrow", data: { item: it.id } });
    const open = ANSWERABLE.includes(it.status);
    const since =
      it.firstListedOn && it.firstListedOn < day
        ? chip("On your list since " + ui.fmtDay(it.firstListedOn), "amber")
        : null;
    row.append(
      h(
        "div",
        { class: "ws-row-main" },
        h(
          "div",
          { class: "ws-row-title" },
          h("span", { class: "ws-wrank" }, "#" + it.rank),
          "CRM " + it.crmLeadId,
        ),
        h(
          "div",
          { class: "ws-row-meta" },
          h("span", null, it.department),
          h(
            "span",
            { class: "ws-meta" },
            "· " + (it.doctor || "Doctor not mapped"),
          ),
          h(
            "span",
            { class: "ws-meta" },
            "· " + (it.advisedService || "Service not given"),
          ),
          h("span", { class: "ws-meta" }, "· " + contact(it.daysSinceContact)),
        ),
        h(
          "div",
          { class: "ws-row-meta" },
          it.carried ? chip("Carried over", "amber") : null,
          since,
          it.status === "escalated"
            ? chip("With your Unit Head (48 h)", "red")
            : null,
          it.status === "expired"
            ? chip("Dropped: no longer open", "grey")
            : null,
          answerChip(it),
          proofChip(it),
        ),
      ),
      open
        ? h(
            "div",
            {
              class: "ws-row-actions ws-wcodes",
              role: "group",
              aria: { label: "Reply for CRM " + it.crmLeadId },
            },
            Object.entries(CODES).map(([code, label]) =>
              ui.button(
                label + (code === "lost" || code === "call_back" ? "…" : ""),
                () => reply(ctx, it, code, row),
                {
                  small: true,
                  primary: code === "done" && !it.code,
                  ariaLabel: label + ", CRM " + it.crmLeadId,
                },
              ),
            ),
          )
        : null,
    );
    return row;
  }

  async function renderMine(ctx) {
    const [r, hist] = await Promise.all([
      api.worklist(),
      api.worklistHistory().catch(() => null),
    ]);
    if (!ctx.live()) return;
    if (!r?.ok) {
      ctx.paint(ui.errorState(r?.message, () => ctx.refresh()));
      return;
    }
    const items = r.items || [];
    const answeredN = items.filter((i) => i.code).length;
    const notVerified = items.filter((i) => i.proof === "not_verified").length;
    const waiting = items.filter((i) => i.proof === "awaiting_crm").length;
    const left = items.filter(
      (i) => !i.code && NOT_WORKED.includes(i.status),
    ).length;
    const today = h(
      "section",
      { class: "ws-sec", aria: { labelledby: "ws-wl-today" } },
      h(
        "div",
        { class: "ws-sec-head" },
        h("h2", { id: "ws-wl-today" }, "Today, " + ui.fmtDay(r.day)),
        h(
          "p",
          { class: "ws-sec-help" },
          r.sentAt
            ? "Sent at " +
                time(r.sentAt) +
                ". Work each lead in OCTA, then answer it here or on WhatsApp. A lead counts as worked once a call or note shows in the CRM."
            : "Your list is built after the morning data check and sent at the worklist time.",
        ),
      ),
      items.length
        ? h(
            "ul",
            { class: "ws-rows", aria: { label: "Today's leads" } },
            items.map((it) => itemRow(ctx, it, r.day)),
          )
        : ui.emptyState({
            title: "No leads on your list today.",
            detail:
              "Lists are built each working morning once yesterday's data is checked.",
          }),
    );
    const past = hist?.ok ? hist.days : [];
    ctx.paint(
      r.notice
        ? ui.banner({ tone: "amber", title: "Carried over.", text: r.notice })
        : null,
      notVerified
        ? ui.banner({
            tone: "red",
            title:
              notVerified +
              (notVerified === 1 ? " lead" : " leads") +
              " marked done, but no CRM call or note.",
            text: "They are back on your list: log the call or note in the CRM, then mark them done again.",
          })
        : null,
      items.length
        ? tiles("Today's list", [
            [items.length, "Leads"],
            [answeredN, "Answered"],
            [left, "Not answered yet", left > 0],
            [waiting, "Waiting for the CRM"],
            [notVerified, "Done, not in the CRM", notVerified > 0],
          ])
        : null,
      today,
      section(
        "ws-wl-past",
        "Past days",
        "What you answered and what the CRM confirmed, for the last two weeks.",
        past.length
          ? tbl(
              "Past days",
              [
                "Day",
                "Leads",
                "Answered",
                "Verified in the CRM",
                "Done, not in the CRM",
                "Opened",
                "Carried over",
              ],
              past.map((x) =>
                h(
                  "tr",
                  null,
                  h("th", { scope: "row" }, ui.fmtDay(x.day)),
                  h("td", { class: "ws-num" }, String(x.count)),
                  h("td", { class: "ws-num" }, String(x.answered)),
                  h("td", { class: "ws-num" }, String(x.verified)),
                  h("td", { class: "ws-num" }, String(x.notVerified)),
                  h("td", null, x.opened ? "Yes" : "No"),
                  h("td", null, x.carried ? "Yes" : "No"),
                ),
              ),
            )
          : ui.emptyState({ title: "No earlier lists in the last two weeks." }),
      ),
    );
  }

  // ---- Unit worklist ------------------------------------------------------------------------------------

  async function sendList(ctx, list, unitKey) {
    let pv;
    try {
      pv = await api.previewWorklistSend(list.slmId, unitKey);
    } catch (e) {
      ui.toast("Not sent: " + (e?.message || "try again."), "red");
      return;
    }
    if (!pv?.ok) {
      ui.toast(pv?.message || "This list cannot be sent now.", "red");
      return;
    }
    const p = pv.preview.proposed;
    const r = await ui.confirmPreview({
      title:
        p.mode === "send_again" ? "Send the list again" : "Send the list now",
      preview: pv.preview,
      confirmLabel: p.mode === "send_again" ? "Send again" : "Send now",
      body: h(
        "dl",
        { class: "ws-dl" },
        h("dt", null, "To"),
        h("dd", null, p.to.name),
        h("dt", null, "Leads"),
        h("dd", null, String(p.leads)),
        h("dt", null, "Day"),
        h("dd", null, ui.fmtDay(p.day)),
      ),
      onConfirm: () =>
        api.confirm({ token: pv.preview.token, idempotencyKey: key() }),
    });
    if (r?.ok) {
      ui.toast(
        r.result?.status === "queued_quiet_hours"
          ? "Queued: it goes when quiet hours end."
          : "Sent to " + p.to.name + ".",
        "green",
      );
      if (ctx.live()) ctx.refresh();
    }
  }

  async function reassign(ctx, unitKey, crmLeadId, fromSlmId, slms) {
    const others = slms.filter((s) => s.slmId !== fromSlmId);
    if (!others.length) {
      ui.toast("No other SLM in this unit has a list today to take it.", "red");
      return;
    }
    const pick = ui.select(
      others.map((s) => [s.slmId, s.slmName]),
      others[0].slmId,
    );
    let to = null;
    await new Promise((resolve) =>
      ui.openDialog({
        title: "Reassign CRM " + crmLeadId,
        describe:
          "The lead moves to another SLM in the CRM. You will see the change before it is made.",
        body: ui.field("Give it to", pick),
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Preview",
            primary: true,
            run: () => {
              to = pick.value;
              return true;
            },
          },
        ],
        onClose: resolve,
      }),
    );
    if (!to) return;
    const pv = await api
      .previewCrm({ type: "reassign_lead", unitKey, crmLeadId, toSlm: to })
      .catch((e) => ({
        ok: false,
        message: e?.message,
      }));
    if (!pv?.ok) {
      ui.toast(pv?.message || "This lead cannot be reassigned now.", "red");
      return;
    }
    const prop = pv.preview.proposed || {};
    const cur = pv.preview.current || {};
    const r = await ui.confirmPreview({
      title: "Reassign CRM " + crmLeadId,
      preview: pv.preview,
      confirmLabel: "Reassign",
      body: h(
        "dl",
        { class: "ws-dl" },
        h("dt", null, "From"),
        h("dd", null, cur.slm || "—"),
        h("dt", null, "To"),
        h("dd", null, prop.slm || "—"),
      ),
      onConfirm: () =>
        api.confirm({ token: pv.preview.token, idempotencyKey: key() }),
    });
    if (r?.ok) {
      ui.toast("Reassign sent to the CRM for CRM " + crmLeadId + ".", "green");
      if (ctx.live()) ctx.refresh();
    }
  }

  function openedText(l) {
    if (l.opened)
      return "Opened " + time(l.opened.at) + " (" + l.opened.via + ")";
    return l.sentAt ? "Not opened" : "—";
  }
  function sentText(l) {
    if (l.sentAt) return "Sent " + time(l.sentAt);
    if (l.sendStatus === "nothing_to_send") return "Nothing to send";
    if (l.sendStatus)
      return "Not sent (" + String(l.sendStatus).replace(/_/g, " ") + ")";
    return "Not sent yet";
  }

  async function renderUnit(ctx) {
    const mine = ctx.me?.unitKeys || [];
    const unitKey = ctx.query.get("unit") || mine[0];
    const day = ctx.query.get("day") || ctx.today;
    if (!unitKey) {
      ctx.paint(
        ui.emptyState({ title: "You have no units in Command Center yet." }),
      );
      return;
    }
    const r = await api.worklistUnit(unitKey, day);
    if (!ctx.live()) return;
    const unitSel = ui.select(
      mine.map((k) => [k, ctx.units?.[k] || k]),
      unitKey,
      { "aria-label": "Unit" },
    );
    const dayIn = h("input", {
      type: "date",
      class: "ws-input",
      value: day,
      max: ctx.today,
      "aria-label": "Day",
    });
    const go = () =>
      ws.go(
        "worklist-unit",
        null,
        "unit=" +
          encodeURIComponent(unitSel.value) +
          "&day=" +
          encodeURIComponent(dayIn.value || ctx.today),
      );
    unitSel.addEventListener("change", go);
    dayIn.addEventListener("change", go);
    const toolbar = h(
      "div",
      { class: "ws-toolbar ws-wtoolbar" },
      ui.field("Unit", unitSel),
      ui.field("Day", dayIn),
    );
    if (!r?.ok) {
      ctx.paint(
        toolbar,
        ui.emptyState({
          title: r?.message || "This unit's worklists could not be read.",
        }),
      );
      return;
    }
    const act = canAct(ctx.me) && day === ctx.today;
    const t = r.totals;
    const slms = r.lists.map((l) => ({ slmId: l.slmId, slmName: l.slmName }));
    const silent = r.silent || [];
    const rows = r.lists.map((l) =>
      h(
        "tr",
        null,
        h(
          "th",
          { scope: "row" },
          l.slmName,
          l.carried ? h("span", { class: "ws-meta" }, " · carried over") : null,
        ),
        h("td", { class: "ws-num" }, String(l.count)),
        h("td", null, sentText(l)),
        h(
          "td",
          null,
          l.sentAt && !l.opened ? chip("Not opened", "amber") : openedText(l),
        ),
        h("td", { class: "ws-num" }, l.answered + " of " + l.count),
        h("td", { class: "ws-num" }, String(l.verified)),
        h("td", { class: "ws-num" }, String(l.notWorked)),
        h(
          "td",
          null,
          l.silent
            ? chip("Silent " + l.silent.listDays.length + " days", "red")
            : "",
        ),
        h(
          "td",
          null,
          act && l.count
            ? ui.button(
                l.sentAt ? "Send again" : "Send now",
                () => sendList(ctx, l, r.unitKey),
                {
                  small: true,
                  ariaLabel:
                    (l.sentAt ? "Send again to " : "Send now to ") + l.slmName,
                },
              )
            : "",
        ),
      ),
    );
    const notWorked = [];
    for (const l of r.lists)
      for (const it of l.items)
        if (!it.code && NOT_WORKED.includes(it.status))
          notWorked.push({ l, it });
    const leadRow = (crmLeadId, dept, slmName, fromSlmId, note) =>
      h(
        "li",
        { class: "ws-row" },
        h(
          "div",
          { class: "ws-row-main" },
          h("div", { class: "ws-row-title" }, "CRM " + crmLeadId),
          h(
            "div",
            { class: "ws-row-meta" },
            h("span", null, dept),
            h("span", { class: "ws-meta" }, "· " + slmName),
            note,
          ),
        ),
        act
          ? h(
              "div",
              { class: "ws-row-actions" },
              ui.button(
                "Reassign…",
                () => reassign(ctx, r.unitKey, crmLeadId, fromSlmId, slms),
                {
                  small: true,
                  ariaLabel: "Reassign CRM " + crmLeadId,
                },
              ),
            )
          : null,
      );
    ctx.paint(
      toolbar,
      silent.length
        ? ui.banner({
            tone: "red",
            title:
              silent.length +
              (silent.length === 1 ? " SLM has" : " SLMs have") +
              " not opened or answered their last lists.",
            text:
              silent
                .map(
                  (f) =>
                    f.slmName +
                    " (" +
                    f.listDays.map(ui.fmtDay).join(", ") +
                    ")",
                )
                .join("; ") + ". Talk to them today.",
          })
        : null,
      r.lists.length
        ? tiles("This day's worklists", [
            [t.lists, "SLM lists"],
            [t.sent, "Sent"],
            [t.opened, "Opened", t.sent > t.opened],
            [t.answered + " / " + t.items, "Leads answered"],
            [t.notWorked, "Not worked", t.notWorked > 0],
          ])
        : null,
      section(
        "ws-wu-lists",
        "Each SLM's list",
        "A list counts as opened when the SLM opens it here or taps Show list on WhatsApp, or answers a lead.",
        r.lists.length
          ? tbl(
              "Each SLM's list",
              [
                "SLM",
                "Leads",
                "Sent",
                "Opened",
                "Answered",
                "Verified",
                "Not worked",
                "Flag",
                "",
              ],
              rows,
            )
          : ui.emptyState({
              title: "No worklists for this unit on " + ui.fmtDay(day) + ".",
              detail:
                "Lists are built on working days once the data is checked, in units with the worklist switched on.",
            }),
      ),
      section(
        "ws-wu-left",
        "Leads not worked",
        "No reply yet, or marked done without a CRM call or note.",
        notWorked.length
          ? h(
              "ul",
              { class: "ws-rows", aria: { label: "Leads not worked" } },
              notWorked.map(({ l, it }) =>
                leadRow(
                  it.crmLeadId,
                  it.department,
                  l.slmName,
                  l.slmId,
                  it.status === "not_verified"
                    ? chip("Done, no CRM call or note", "red")
                    : null,
                ),
              ),
            )
          : ui.emptyState({
              title: "Every lead on this day's lists has an answer.",
            }),
      ),
      section(
        "ws-wu-untouched",
        "Untouched for 48 hours",
        "Leads still without a call or note in the CRM 48 hours after they first went out.",
        r.untouched.length
          ? h(
              "ul",
              { class: "ws-rows", aria: { label: "Untouched leads" } },
              r.untouched.map((e) =>
                leadRow(
                  e.crmLeadId,
                  e.department,
                  e.slmName,
                  e.slmId,
                  chip(
                    "Since " +
                      ui.fmtDay(e.firstListedOn) +
                      ", " +
                      e.hours +
                      " h",
                    "amber",
                  ),
                ),
              ),
            )
          : ui.emptyState({ title: "No untouched leads." }),
      ),
    );
  }

  ws.register("worklist", {
    title: "My worklist",
    allow: isSlm,
    render: renderMine,
  });
  ws.register("worklist-unit", {
    title: "Unit worklist",
    allow: canSeeUnit,
    render: renderUnit,
  });
})();
