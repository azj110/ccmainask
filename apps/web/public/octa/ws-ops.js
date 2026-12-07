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
    // --- am-actions-ux ---
    escalate: "Escalate",
    evidence: "Add evidence",
    cancel: "Cancel action",
    delete: "Delete",
    restore: "Restore",
    // --- end am-actions-ux ---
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
    escalate: "escalated", // am-actions-ux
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
    escalate: "Escalated", // am-actions-ux
    evidence: "Evidence added", // am-actions-ux
  };
  // --- am-actions-ux --- reasons offered for the new moves; free text is always allowed too
  const ESCALATE_REASONS = [
    ["blocked", "Blocked by something I can't fix"],
    ["needs_decision", "Needs a decision above me"],
    ["no_capacity", "Not enough people or time"],
    ["other", "Other"],
  ];
  const CANCEL_REASONS = [
    ["no_longer_needed", "No longer needed"],
    ["replaced", "Replaced by another action"],
    ["wrong_target", "Aimed at the wrong thing"],
    ["other", "Other"],
  ];
  const DELETE_REASONS = [
    ["raised_twice", "Raised twice"],
    ["wrong_unit", "Wrong unit or owner"],
    ["raised_by_mistake", "Raised by mistake"],
    ["other", "Other"],
  ];
  const REASON_LABELS = Object.fromEntries([
    ...ESCALATE_REASONS,
    ...CANCEL_REASONS,
    ...DELETE_REASONS,
  ]);
  // --- end am-actions-ux ---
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
    // --- am-actions-ux --- edit is the action page's inline form; cancel, delete and restore preview first
    if (op === "edit") {
      if (opts.onEdit) return opts.onEdit();
      ws.go("action", a.actionId, "edit=1");
      return true;
    }
    if (op === "cancel" || op === "delete" || op === "restore")
      return stopOrRestore(a, op, opts);
    if (op === "evidence") return evidence(a, opts);
    // --- end am-actions-ux ---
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
    } else if (op === "escalate") {
      // am-actions-ux
      const r = await ui.reasonDialog({
        title: "Escalate: " + a.title,
        describe:
          "It goes one level up the owner's reporting line with its history. Say what is in the way.",
        reasons: ESCALATE_REASONS,
        confirmLabel: "Escalate",
      });
      if (!r) return false;
      body = {
        ...body,
        reason:
          label(r) + (r.text && r.reason !== "other" ? ": " + r.text : ""),
      };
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

  // --- am-actions-ux --------------------------------------------------------------------------------
  /** A reason code reads as its words in the thread; "other" is the person's own text. */
  function label(r) {
    if (r.reason === "other" || !r.reason) return r.text;
    return REASON_LABELS[r.reason] || r.reason;
  }

  /** Cancel, delete or restore: reason (and the branch below, for cancel), preview with warnings, confirm. */
  async function stopOrRestore(a, op, opts) {
    let body = {};
    if (op !== "restore") {
      const r = await stopDialog(a, op);
      if (!r) return false;
      body = r;
    }
    const p = await api.previewTransition(a.actionId, op, body);
    if (!p.ok) {
      ui.toast("Not possible: " + p.message, "red");
      return false;
    }
    const saved = await ui.confirmPreview({
      title:
        op === "cancel"
          ? "Cancel this action?"
          : op === "delete"
            ? "Delete this action?"
            : "Restore this action?",
      preview: p.preview,
      body: h(
        "dl",
        { class: "ws-dl" },
        h("dt", null, "Action"),
        h("dd", null, a.actionId + " · " + a.title),
        body.reason
          ? [h("dt", null, "Reason"), h("dd", null, body.reason)]
          : null,
        h("dt", null, "Becomes"),
        h("dd", null, ui.statusChip(NEXT_STATUS[op])),
      ),
      confirmLabel: LABELS[op],
      onConfirm: () =>
        api.confirm({
          token: p.preview.token,
          idempotencyKey: op + "-" + p.preview.token.slice(0, 40),
        }),
    });
    if (!saved?.ok) return false;
    ui.toast(
      op === "cancel"
        ? "Cancelled. The owner and raiser are told."
        : op === "delete"
          ? "Deleted. It no longer shows on boards or counts."
          : "Restored as a proposal. The owner is asked to accept it.",
      "green",
    );
    opts.onSaved?.(saved);
    return true;
  }
  const NEXT_STATUS = {
    cancel: "cancelled",
    delete: "deleted",
    restore: "proposed",
  };
  function stopDialog(a, op) {
    return new Promise((resolve) => {
      const name = "ws-stop-" + a.actionId;
      const reasons = op === "cancel" ? CANCEL_REASONS : DELETE_REASONS;
      const picks = h(
        "fieldset",
        { class: "ws-fieldset" },
        h("legend", { class: "ws-label" }, "Why?"),
        reasons.map(([value, text], i) =>
          h(
            "label",
            { class: "ws-radio" },
            h("input", {
              type: "radio",
              name,
              value,
              checked: i === 0 ? true : null,
            }),
            text,
          ),
        ),
      );
      const text = h("textarea", {
        class: "ws-input ws-textarea",
        rows: "3",
        maxlength: "500",
      });
      const more = ui.field("Say more (optional; required for Other)", text);
      const cascade = h("input", {
        type: "checkbox",
        checked: true,
        class: "ws-check-inline",
      });
      const kids =
        op === "cancel" && a.childCount
          ? h(
              "label",
              { class: "ws-radio" },
              cascade,
              h(
                "span",
                null,
                h("b", null, "Also cancel the open actions below it. "),
                "Unticked, the cancel is refused while any of them is open.",
              ),
            )
          : null;
      let out = null;
      ui.openDialog({
        title: (op === "cancel" ? "Cancel: " : "Delete: ") + a.title,
        describe:
          op === "cancel"
            ? "Stops the action for good. It stays on record with your reason, and the owner and raiser are told."
            : "For an action raised by mistake. It leaves every board and count; a process admin can restore it for a while.",
        body: h("div", null, picks, more, kids),
        actions: [
          { label: "Keep it", run: () => true },
          {
            label: "Next: check it",
            primary: true,
            danger: true,
            run: ({ message }) => {
              const reason = picks.querySelector("input:checked")?.value;
              const t = text.value.trim();
              if (reason === "other" && t.length < 3) {
                message.textContent = "Add a line saying why.";
                text.focus();
                return false;
              }
              out = {
                reason: label({ reason, text: t }),
                ...(t && reason !== "other" ? { text: t } : {}),
                ...(kids ? { cascade: cascade.checked } : {}),
              };
              return true;
            },
          },
        ],
        onClose: () => resolve(out),
      });
    });
  }

  /** Evidence: a note and/or one PDF, PNG or JPEG; the file is stored first, then recorded in the thread. */
  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new window.FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] || "");
      r.onerror = () => reject(new Error("The file could not be read."));
      r.readAsDataURL(file);
    });
  }
  async function evidence(a, opts) {
    const note = h("textarea", {
      class: "ws-input ws-textarea",
      rows: "3",
      maxlength: "2000",
    });
    const file = h("input", {
      type: "file",
      class: "ws-input",
      accept: "application/pdf,image/png,image/jpeg",
    });
    const fNote = ui.field("What was done", note);
    const fFile = ui.field(
      "File (optional)",
      file,
      "A PDF, PNG or JPEG, up to 2 MB. No patient names, numbers or IDs in it.",
    );
    let saved = null;
    await new Promise((resolve) =>
      ui.openDialog({
        title: "Add evidence: " + a.title,
        describe:
          a.verification === "raiser"
            ? "The raiser confirms from what you add here."
            : "It goes on the action's thread for everyone on it.",
        body: h("div", null, fNote, fFile),
        actions: [
          { label: "Cancel", run: () => true },
          {
            label: "Add evidence",
            primary: true,
            run: async ({ message }) => {
              const f = file.files?.[0];
              const text = note.value.trim();
              if (!f && !text) {
                fNote.setError("Write a line or attach a file.");
                note.focus();
                return false;
              }
              let attachmentKey;
              if (f) {
                if (
                  !["application/pdf", "image/png", "image/jpeg"].includes(
                    f.type,
                  )
                ) {
                  fFile.setError("Attach a PDF, PNG or JPEG file.");
                  return false;
                }
                message.textContent = "Uploading…";
                const up = await api.uploadFile(
                  a.actionId,
                  f.type,
                  await readBase64(f),
                );
                if (!up.ok) {
                  message.textContent = "";
                  fFile.setError(up.message);
                  return false;
                }
                attachmentKey = up.attachmentKey;
              }
              const r = await api.transition(a.actionId, "evidence", {
                expectedVersion: a.version,
                ...(text ? { text } : {}),
                ...(attachmentKey ? { attachmentKey } : {}),
              });
              if (!r.ok) {
                message.textContent = r.message;
                return false;
              }
              saved = r;
              return true;
            },
          },
        ],
        onClose: resolve,
      }),
    );
    if (saved) {
      ui.toast("Evidence added to the thread.", "green");
      opts.onSaved?.(saved);
    }
    return !!saved;
  }
  // --- end am-actions-ux ---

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
      // --- am-actions-ux ---
      "evidence",
      "escalate",
      "restore",
      "cancel",
      "delete",
      // --- end am-actions-ux ---
    ];
    const ops = order.filter((op) => a.allowed?.includes(op));
    return ops.map((op, i) => {
      const blocked = a.blocked?.[op];
      return ui.button(
        LABELS[op],
        () =>
          run(a, op, {
            el: opts.el?.(),
            onSaved: opts.onSaved,
            onEdit: opts.onEdit, // am-actions-ux: the action page edits inline
          }),
        {
          primary: i === 0 && !blocked,
          danger: ["reject", "reject_done", "cancel", "delete"].includes(op), // am-actions-ux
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

  ws.ops = { run, bulkAccept, buttonsFor, rowEffect, LABELS, compare };
})();
