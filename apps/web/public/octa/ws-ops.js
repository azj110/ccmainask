/* global window */
/*
 * Action workspace — the decisions every page offers (lane am-workspace, principle 2).
 * Accept, reject with a reason, confirm or reject a claim, claim done, start, reopen, extend,
 * close and edit, each with the 10-second undo from OCTA_WS.act and the action's version.
 * Pages draw only the operations the API lists in action.allowed.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const C = api.constants;

  const LABELS = {
    accept: "Accept",
    reject: "Reject",
    edit: "Edit",
    start: "Start",
    claim_done: "Claim done",
    confirm_done: "Confirm done",
    reject_done: "Reject claim",
    reopen: "Reopen with new date",
    extend: "Extend",
    close: "Close action",
    add_child: "Add child action",
    comment: "Comment",
  };
  const NEXT = {
    accept: "accepted",
    reject: "rejected",
    start: "in_progress",
    claim_done: "done_claimed",
    confirm_done: "closed",
    reject_done: "in_progress",
    reopen: "in_progress",
    extend: "in_progress",
    close: "closed",
  };
  const DONE_TEXT = {
    accept: "Accepted",
    reject: "Rejected",
    start: "Started",
    claim_done: "Claimed done",
    confirm_done: "Confirmed done",
    reject_done: "Claim rejected",
    reopen: "Reopened",
    extend: "Extended",
    close: "Closed",
  };
  const CLOSE_REASONS = [
    ["result_reached", "The result is reached"],
    ["no_longer_needed", "No longer needed"],
    ["replaced", "Replaced by another action"],
    ["other", "Other"],
  ];

  /** Optimistic look for a row or header: new status chip, buttons off, until undo or save. */
  function rowEffect(el, status) {
    if (!el) return { apply() {}, revert() {} };
    const chip = el.querySelector(".ws-status");
    const buttons = [
      ...el.querySelectorAll("button[data-ws-op], .ws-row-actions button"),
    ];
    let replaced = null;
    return {
      apply() {
        el.classList.add("is-pending");
        if (chip) {
          replaced = ui.statusChip(status);
          chip.replaceWith(replaced);
        }
        for (const b of buttons) b.disabled = true;
      },
      revert() {
        el.classList.remove("is-pending");
        if (replaced && chip) replaced.replaceWith(chip);
        for (const b of buttons) b.disabled = false;
      },
    };
  }

  function dateDialog({ title, describe, label, min }) {
    return new Promise((resolve) => {
      const input = h("input", {
        type: "date",
        class: "ws-input",
        min,
        value: api.addDays(min, 7),
      });
      const f = ui.field(label, input);
      let out = null;
      ui.openDialog({
        title,
        describe,
        body: f,
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Save",
            primary: true,
            run: () => {
              if (!input.value || input.value < min) {
                f.setError("Pick a date from " + ui.fmtDay(min) + " on.");
                input.focus();
                return false;
              }
              out = input.value;
              return true;
            },
          },
        ],
        onClose: () => resolve(out),
      });
    });
  }
  function claimDialog(a) {
    return new Promise((resolve) => {
      const area = h("textarea", {
        class: "ws-input ws-textarea",
        rows: "4",
        maxlength: "1000",
      });
      const needs = a.verification === "raiser";
      const f = ui.field(
        needs ? "Evidence for the raiser (required)" : "Note (optional)",
        area,
        needs
          ? "The data can't show this one, so the raiser confirms from what you write here. Say what was done and where the proof is."
          : "The server checks the data on " +
              ui.fmtDay(a.checkDate) +
              "; leading indicators after 7 days.",
      );
      let out = null;
      ui.openDialog({
        title: "Claim done: " + a.title,
        body: f,
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Claim done",
            primary: true,
            run: () => {
              if (needs && !area.value.trim()) {
                f.setError("Add the evidence first.");
                area.focus();
                return false;
              }
              out = { text: area.value.trim() };
              return true;
            },
          },
        ],
        onClose: () => resolve(out),
      });
    });
  }

  /**
   * Run one operation on one action. opts: { el (row or header to update), onSaved(result) }.
   * Returns false when the user cancelled a dialog.
   */
  async function run(a, op, opts = {}) {
    if (op === "edit") return edit(a, opts);
    if (op === "add_child") {
      ws.go("raise", null, "parent=" + encodeURIComponent(a.actionId));
      return true;
    }
    let body = { expectedVersion: a.version };
    if (op === "reject") {
      const r = await ui.reasonDialog({
        title: "Reject: " + a.title,
        describe:
          "The reason goes on the action's thread and to the detection rule's owner.",
        reasons: C.REJECT_REASONS,
      });
      if (!r) return false;
      body = { ...body, ...r };
    } else if (op === "reject_done") {
      const r = await ui.reasonDialog({
        title: "Reject the claim: " + a.title,
        describe: "The action reopens for the owner with your reason.",
        reasons: C.CLAIM_REJECT_REASONS,
        confirmLabel: "Reject claim",
        requireText: true,
      });
      if (!r) return false;
      body = { ...body, ...r };
    } else if (op === "close") {
      const r = await ui.reasonDialog({
        title: "Close: " + a.title,
        reasons: CLOSE_REASONS,
        confirmLabel: "Close action",
      });
      if (!r) return false;
      body = { ...body, ...r };
    } else if (op === "claim_done") {
      const r = await claimDialog(a);
      if (!r) return false;
      body = { ...body, ...r };
    } else if (op === "reopen" || op === "extend") {
      const d = await dateDialog({
        title: (op === "reopen" ? "Reopen: " : "Extend: ") + a.title,
        describe:
          op === "reopen"
            ? "An action reopens once. A second slip escalates to the owner's manager."
            : "The owner is told the new date.",
        label: "New due date",
        min: api.today(),
      });
      if (!d) return false;
      body = { ...body, dueDate: d };
    }
    const effect = rowEffect(opts.el, NEXT[op]);
    ws.act({
      text: DONE_TEXT[op] + ": " + a.title,
      optimistic: effect.apply,
      revert: effect.revert,
      send: () => api.transition(a.actionId, op, body),
      done: (r) => opts.onSaved?.(r),
    });
    return true;
  }

  /** Accept several proposals in one go, with one undo (principle 2). */
  function bulkAccept(list, opts = {}) {
    const effects = list.map((a) =>
      rowEffect(opts.rowFor?.(a.actionId), "accepted"),
    );
    return ws.act({
      text:
        "Accepted " +
        list.length +
        " proposal" +
        (list.length === 1 ? "" : "s"),
      optimistic: () => effects.forEach((e) => e.apply()),
      revert: () => effects.forEach((e) => e.revert()),
      send: async () => {
        const results = [];
        for (const a of list)
          results.push(
            await api.transition(a.actionId, "accept", {
              expectedVersion: a.version,
            }),
          );
        const failed = results.filter((r) => !r.ok);
        return failed.length
          ? {
              ok: false,
              reason: failed[0].reason,
              message: failed.length + " not accepted: " + failed[0].message,
            }
          : { ok: true };
      },
      done: (r) => opts.onSaved?.(r),
    });
  }

  /** Edit a proposal (US-1.8): due date, owner, target. Preview → confirm; history keeps the old values. */
  async function edit(a, opts) {
    const people = await api.people(a.unitKey);
    const due = h("input", {
      type: "date",
      class: "ws-input",
      value: a.dueDate,
      min: api.today(),
    });
    const owner = ui.select(
      people.map((p) => [
        p.userId,
        p.name + " · " + (ui.ROLES[p.role] || p.role),
      ]),
      a.ownerId,
    );
    const target = a.metric
      ? h("input", {
          type: "number",
          step: "0.1",
          class: "ws-input",
          value: a.metric.target ?? "",
        })
      : null;
    const fDue = ui.field("Due date", due);
    const fOwner = ui.field("Owner", owner);
    const fTarget = target
      ? ui.field(
          "Target value (" +
            (C.MEASURES[a.metric.measure]?.label || a.metric.measure) +
            ")",
          target,
        )
      : null;
    let saved = null;
    await new Promise((resolve) =>
      ui.openDialog({
        title: "Edit proposal",
        describe: a.title,
        body: h("div", { class: "ws-form-grid" }, fDue, fOwner, fTarget),
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Preview",
            primary: true,
            run: async ({ close, message }) => {
              const r = await api.previewEdit(a.actionId, {
                dueDate: due.value,
                ownerId: owner.value,
                ...(target ? { target: target.value } : {}),
              });
              if (!r.ok) {
                fDue.setError(r.errors?.dueDate);
                fOwner.setError(r.errors?.ownerId);
                fTarget?.setError(r.errors?.target);
                message.textContent = r.message;
                return false;
              }
              close();
              const names = Object.fromEntries(
                people.map((p) => [p.userId, p.name]),
              );
              saved = await ui.confirmPreview({
                title: "Confirm the edit",
                preview: r.preview,
                body: compare(r.preview.current, r.preview.proposed, names),
                confirmLabel: "Save edit",
                onConfirm: () =>
                  api.confirm({
                    token: r.preview.token,
                    idempotencyKey: "edit-" + r.preview.token,
                  }),
              });
              return true;
            },
          },
        ],
        onClose: resolve,
      }),
    );
    if (saved?.ok) {
      ui.toast("Edit saved. The original values stay in the history.", "green");
      opts.onSaved?.(saved);
    }
    return !!saved;
  }
  function compare(before, after, names) {
    const rows = [];
    const add = (label, b, a) =>
      rows.push(
        h(
          "tr",
          { class: b !== a ? "is-changed" : null },
          h("th", { scope: "row" }, label),
          h("td", null, b),
          h("td", null, a),
        ),
      );
    add("Due date", ui.fmtDay(before.dueDate), ui.fmtDay(after.dueDate));
    add(
      "Owner",
      names[before.ownerId] || before.ownerId,
      names[after.ownerId] || after.ownerId,
    );
    if (before.metric)
      add(
        "Target",
        String(before.metric.target ?? "—"),
        String(after.metric?.target ?? "—"),
      );
    return h(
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
      h("tbody", null, rows),
    );
  }

  /** Buttons for the allowed operations: the first is primary (one primary button per row). */
  function buttonsFor(a, opts = {}) {
    const order = opts.order || [
      "accept",
      "confirm_done",
      "start",
      "claim_done",
      "reopen",
      "extend",
      "close",
      "reject",
      "reject_done",
      "edit",
      "add_child",
    ];
    const ops = order.filter((op) => a.allowed?.includes(op));
    return ops.map((op, i) => {
      const blocked = a.blocked?.[op];
      return ui.button(
        LABELS[op],
        () => run(a, op, { el: opts.el?.(), onSaved: opts.onSaved }),
        {
          primary: i === 0 && !blocked,
          danger: op === "reject" || op === "reject_done",
          small: opts.small,
          disabled: !!blocked,
          title: blocked || null,
          keys: op === "accept" ? "a" : op === "reject" ? "r" : null,
          ariaLabel:
            LABELS[op] + ": " + a.title + (blocked ? " (" + blocked + ")" : ""),
          data: { wsOp: op },
        },
      );
    });
  }

  ws.ops = { run, bulkAccept, buttonsFor, rowEffect, LABELS };
})();
