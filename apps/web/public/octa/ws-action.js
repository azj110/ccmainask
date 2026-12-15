/* global window, document */
/*
 * Action page (lane am-workspace, US-1.23 link target, principles 3, 4, 7 and 11; reworked by lane
 * am-actions-ux, docs/action-mcp/actions-ux.md). The one page every email and WhatsApp link opens:
 * header with the state and every next move this person has, an inline edit form (preview → confirm,
 * version conflicts named), what done looks like, child actions, evidence with files, one thread with a
 * Changes filter for the edit history, and the measure it is checked on. Works at 375 px.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const C = api.constants;
  const CHANGE_KINDS = [
    "created",
    "accepted",
    "edited",
    "rejected",
    "status",
    "done_claimed",
    "verified",
    "confirmed_by_raiser",
    "rejected_by_raiser",
    "escalated",
    "closed",
    "cancelled",
    "deleted",
    "restored",
    "child_added",
  ];

  async function render(ctx) {
    let data;
    let editing = ctx.query.get("edit") === "1";
    let threadFilter = "all";
    let targets = null;
    const save = h("span", { class: "ws-save" });

    async function load() {
      data = await api.getAction(ctx.id);
      if (!ctx.live()) return;
      if (!data.ok) {
        ctx.setTitle("Action not available");
        ctx.paint(
          ui.emptyState({
            title: "This action isn't available to you.",
            detail:
              "It may have been deleted, or it belongs to a unit outside your scope. If someone sent you this link, ask them to check the owner.",
            action: ui.link("Go to My day", "#ws/day", "ws-btn ws-btn-primary"),
          }),
        );
        return;
      }
      if (editing && !data.action.allowed.includes("edit")) editing = false;
      if (editing && !targets) targets = await api.targets();
      paint();
    }

    function lastEvent(kind) {
      return data.thread.filter((e) => e.kind === kind).at(-1);
    }
    function who(e) {
      return (
        (data.names[e.actor] || "Someone") +
        " on " +
        ui.fmtDay(e.at.slice(0, 10)) +
        (e.reason ? ": " + e.reason + "." : ".")
      );
    }

    /** Deleted, cancelled and escalated say so first, with who, when and why. */
    function stateBanner(a) {
      if (a.status === "deleted") {
        const e = lastEvent("deleted");
        return ui.banner({
          tone: "amber",
          title: "Deleted.",
          text:
            (e ? "Deleted by " + who(e) + " " : "") +
            "It shows on no board or count. A process admin can restore it for a while after the delete.",
        });
      }
      if (a.status === "cancelled") {
        const e = lastEvent("cancelled");
        return ui.banner({
          tone: "neutral",
          title: "Cancelled.",
          text: e ? "Cancelled by " + who(e) : "",
        });
      }
      if (a.status === "escalated") {
        const e = lastEvent("escalated");
        const to = e?.mentions?.[0];
        return ui.banner({
          tone: "red",
          title:
            "Escalated" +
            (to ? " to " + (data.names[to] || "a manager") : "") +
            ".",
          text: e?.reason ? "Why: " + e.reason : "",
        });
      }
      return null;
    }

    function fact(label, value) {
      return h("div", null, h("dt", null, label), h("dd", null, value));
    }

    function paint() {
      const a = data.action;
      const n = data.names;
      ctx.setTitle(a.title);
      ui.saveState(save, "version", { version: a.version });
      const done = ui.FINISHED.includes(a.status);
      const crumbs = data.parents.length
        ? h(
            "nav",
            { class: "ws-crumbs", aria: { label: "Parent actions" } },
            h(
              "ol",
              null,
              data.parents.map((p) =>
                h(
                  "li",
                  null,
                  p.visible
                    ? ui.link(p.title, "#ws/action/" + p.actionId)
                    : h("span", { class: "ws-sub" }, p.title),
                ),
              ),
            ),
          )
        : null;
      let header;
      const buttons = ws.ops.buttonsFor(a, {
        el: () => header,
        onSaved: (r) => (r?.ok ? afterSave() : null),
        onEdit: () => {
          editing = true;
          void (async () => {
            if (!targets) targets = await api.targets();
            paint();
            document.getElementById("ws-edit-title")?.focus();
          })();
          return true;
        },
      });
      const blockedNote =
        a.blocked?.claim_done && a.allowed.includes("claim_done")
          ? h("p", { class: "ws-hint" }, "Claim done: " + a.blocked.claim_done)
          : null;
      const bar = buttons.length
        ? h(
            "div",
            {
              class: "ws-actionbar",
              role: "group",
              aria: { label: "What you can do" },
            },
            buttons,
            blockedNote,
          )
        : h(
            "p",
            { class: "ws-hint ws-actionbar-none" },
            done
              ? "This action is " +
                  (ui.STATUS[a.status]?.[0] || a.status).toLowerCase() +
                  ". Nothing left to do."
              : "Nothing for you to do on this one right now. You'll be told if that changes.",
          );
      header = h(
        "header",
        { class: "ws-card ws-action-head" },
        crumbs,
        h(
          "div",
          { class: "ws-head-top" },
          ui.typeTag(a.type),
          h("span", { class: "ws-meta" }, a.actionId),
          h("span", { class: "ws-meta" }, ctx.units[a.unitKey] || a.unitKey),
          save,
        ),
        h(
          "div",
          { class: "ws-chips" },
          ui.statusChip(a.status),
          ui.verificationChip(a),
          ui.dateChip("due", a.dueDate, data.today, done),
          a.checkDate
            ? ui.dateChip("check", a.checkDate, data.today, done)
            : null,
          a.slips
            ? h(
                "span",
                { class: "ws-chip ws-tone-red" },
                a.slips === 1
                  ? "Slipped once"
                  : "Slipped " + a.slips + " times",
              )
            : null,
        ),
        h(
          "dl",
          { class: "ws-facts" },
          fact("Owner", ui.personTag(n[a.ownerId] || "Unknown")),
          fact("Raised by", n[a.raisedBy] || "Unknown"),
          fact("About", a.target.label),
          fact("Due", ui.fmtLong(a.dueDate)),
          a.checkDate ? fact("Check", ui.fmtLong(a.checkDate)) : null,
          a.updatedBy
            ? fact(
                "Last change",
                (n[a.updatedBy] || "Someone") +
                  " · " +
                  ui.fmtTime(a.updatedAt, data.today),
              )
            : null,
        ),
        bar,
      );
      const expected = editing
        ? editForm(a)
        : h(
            "section",
            { class: "ws-card", aria: { labelledby: "ws-exp-h" } },
            h(
              "h2",
              { class: "ws-card-h", id: "ws-exp-h" },
              "What done looks like",
            ),
            h("p", { class: "ws-prose" }, a.expectedResult),
          );
      const evidence = ui.evidencePanel(a, {
        measures: C.MEASURES,
        dataDay: data.dataDay,
        unitLabel: ctx.units[a.unitKey],
        openView: ctx.openView,
      });
      ctx.paint(
        stateBanner(a),
        header,
        h(
          "div",
          { class: "ws-action" },
          h(
            "div",
            { class: "ws-action-main" },
            expected,
            children(a),
            thread(a),
          ),
          h(
            "aside",
            {
              class: "ws-action-side",
              aria: { label: "Evidence and files" },
            },
            evidence,
            files(a),
          ),
        ),
      );
    }

    function children(a) {
      const roll = ui.rollup(data.children);
      const related =
        !a.allowed.includes("add_child") &&
        ctx.me.isLeader &&
        !ui.FINISHED.includes(a.status)
          ? ui.link(
              "Raise a related action",
              "#ws/raise?" +
                new window.URLSearchParams({
                  unit: a.unitKey,
                  target: a.target.kind + ":" + a.target.key,
                  ...(a.metric ? { measure: a.metric.measure } : {}),
                  type: a.type,
                }).toString(),
              "ws-btn ws-btn-sm",
            )
          : null;
      return h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-kids-h" } },
        h(
          "div",
          { class: "ws-card-row" },
          h(
            "h2",
            { class: "ws-card-h", id: "ws-kids-h" },
            "Child actions",
            roll ? h("span", { class: "ws-rollup" }, roll) : null,
          ),
          a.allowed.includes("add_child")
            ? ui.link(
                "Add child action",
                "#ws/raise?parent=" + encodeURIComponent(a.actionId),
                "ws-btn ws-btn-sm",
              )
            : related,
        ),
        data.children.length
          ? h(
              "ul",
              { class: "ws-rows" },
              data.children.map((c) =>
                ui.listRow(c, {
                  names: data.names,
                  units: ctx.units,
                  today: data.today,
                }),
              ),
            )
          : h(
              "p",
              { class: "ws-none" },
              a.allowed.includes("add_child")
                ? "None yet. Break it down for your people with Add child action."
                : "None.",
            ),
      );
    }

    /** Files from the thread, newest first, each a download from the action itself. */
    function files(a) {
      const list = data.thread.filter((e) => e.attachmentKey).reverse();
      return h(
        "section",
        { class: "ws-card ws-files", aria: { labelledby: "ws-files-h" } },
        h(
          "div",
          { class: "ws-card-row" },
          h("h2", { class: "ws-card-h", id: "ws-files-h" }, "Files"),
          a.allowed.includes("evidence")
            ? ui.button(
                "Add evidence",
                () => ws.ops.run(a, "evidence", { onSaved: () => afterSave() }),
                { small: true, data: { wsFiles: "add" } },
              )
            : null,
        ),
        list.length
          ? h(
              "ul",
              { class: "ws-file-list" },
              list.map((e) =>
                h(
                  "li",
                  null,
                  ui.icon("file"),
                  h(
                    "a",
                    {
                      href: api.fileUrl(e.attachmentKey),
                      download: "",
                      class: "ws-file-link",
                    },
                    (e.attachmentKey.endsWith(".pdf") ? "PDF" : "Image") +
                      " from " +
                      (data.names[e.actor] || "someone"),
                  ),
                  h(
                    "span",
                    { class: "ws-sub" },
                    " · " + ui.fmtTime(e.at, data.today),
                  ),
                  e.text ? h("p", { class: "ws-hint" }, e.text) : null,
                ),
              ),
            )
          : h(
              "p",
              { class: "ws-none" },
              a.allowed.includes("evidence")
                ? "No files yet. Add a PDF or a photo of the proof with Add evidence."
                : "No files.",
            ),
      );
    }

    function thread(a) {
      const events =
        threadFilter === "comments"
          ? data.thread.filter((e) => ["comment", "evidence"].includes(e.kind))
          : threadFilter === "changes"
            ? data.thread.filter((e) => CHANGE_KINDS.includes(e.kind))
            : data.thread;
      return h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-thread-h" } },
        h(
          "div",
          { class: "ws-card-row" },
          h(
            "h2",
            { class: "ws-card-h", id: "ws-thread-h" },
            "Thread",
            h(
              "span",
              { class: "ws-sub" },
              " · website, WhatsApp, email and Claude in one place",
            ),
          ),
          ui.segmented(
            "Show in the thread",
            [
              ["all", "All"],
              ["comments", "Notes"],
              ["changes", "Changes"],
            ],
            threadFilter,
            (v) => {
              threadFilter = v;
              paint();
              document
                .querySelector('#ws-thread-h ~ .ws-seg [aria-pressed="true"]')
                ?.focus();
            },
          ),
        ),
        events.length
          ? ui.thread(events, {
              names: data.names,
              today: data.today,
              mentionable: data.mentionable,
              measures: C.MEASURES,
              reasons: [...C.REJECT_REASONS, ...C.CLAIM_REJECT_REASONS],
              fileUrl: api.fileUrl,
            })
          : h(
              "p",
              { class: "ws-none" },
              threadFilter === "changes" ? "No changes yet." : "No notes yet.",
            ),
        a.allowed.includes("comment")
          ? ui.composer({
              mentionable: data.mentionable,
              onSubmit: async (text, mentions) => {
                ui.saveState(save, "saving");
                const r = await api.comment(a.actionId, text, mentions);
                if (!r.ok) {
                  ui.saveState(save, "error", r);
                  return false;
                }
                await afterSave();
                return true;
              },
            })
          : null,
      );
    }

    // ---- inline edit (US-1.8, playbook C13) ---------------------------------------------------------
    function editForm(a) {
      const people = data.mentionable;
      const key = (t) => t.kind + ":" + t.key;
      const title = h("input", {
        type: "text",
        class: "ws-input",
        id: "ws-edit-title",
        maxlength: "200",
        value: a.title,
      });
      const expected = h(
        "textarea",
        { class: "ws-input ws-textarea", rows: "3", maxlength: "1000" },
        a.expectedResult,
      );
      const owner = ui.select(
        [
          ...(people.some((p) => p.userId === a.ownerId)
            ? []
            : [[a.ownerId, data.names[a.ownerId] || a.ownerId]]),
          ...people.map((p) => [p.userId, p.name]),
        ],
        a.ownerId,
      );
      const due = h("input", {
        type: "date",
        class: "ws-input",
        value: a.dueDate,
        min: data.today,
      });
      const check = h("input", {
        type: "date",
        class: "ws-input",
        value: a.checkDate || "",
        min: data.today,
      });
      const options = (targets || [])
        .filter((t) => t.kind !== "unit" || t.key === a.unitKey)
        .map((t) => [key(t), t.label]);
      if (!options.some(([v]) => v === key(a.target)))
        options.unshift([key(a.target), a.target.label]);
      const about = ui.select(options, key(a.target));
      const measure = a.metric
        ? ui.select(
            Object.entries(C.MEASURES).map(([k, v]) => [k, v.label]),
            a.metric.measure,
          )
        : null;
      const target = a.metric
        ? h("input", {
            type: "number",
            step: "0.1",
            class: "ws-input",
            inputmode: "decimal",
            value: a.metric.target ?? "",
          })
        : null;
      const f = {
        title: ui.field("Title", title),
        expectedResult: ui.field("What done looks like", expected),
        ownerId: ui.field(
          "Owner",
          owner,
          a.status === "proposed"
            ? "The new owner is asked to accept it."
            : "The new owner is told it is theirs now; the status stays.",
        ),
        target: ui.field(
          "About",
          about,
          "It stays in " +
            (ctx.units[a.unitKey] || a.unitKey) +
            ". To move units, cancel it and raise it there.",
        ),
        dueDate: ui.field("Due date", due),
        checkDate: ui.field(
          "Check date",
          check,
          a.verification === "data"
            ? "When the server checks the data."
            : "Optional.",
        ),
        metric: measure ? ui.field("Measure", measure) : null,
        targetValue: target ? ui.field("Target value", target) : null,
      };
      const msg = h("p", { class: "ws-field-err", role: "alert" });
      function changes() {
        const out = {};
        if (title.value.trim() !== a.title) out.title = title.value.trim();
        if (expected.value.trim() !== a.expectedResult)
          out.expectedResult = expected.value.trim();
        if (owner.value !== a.ownerId) out.ownerId = owner.value;
        if (due.value !== a.dueDate) out.dueDate = due.value;
        if (check.value && check.value !== (a.checkDate || ""))
          out.checkDate = check.value;
        if (about.value !== key(a.target)) {
          const t = (targets || []).find((x) => key(x) === about.value);
          if (t) out.target = t;
        }
        if (
          a.metric &&
          (measure.value !== a.metric.measure ||
            String(target.value) !== String(a.metric.target ?? ""))
        )
          out.metric = {
            ...a.metric,
            measure: measure.value,
            target: target.value === "" ? null : Number(target.value),
          };
        return out;
      }
      async function submit(e) {
        e?.preventDefault();
        msg.textContent = "";
        for (const x of Object.values(f)) x?.setError("");
        const c = changes();
        if (!Object.keys(c).length) {
          msg.textContent = "Nothing changed yet.";
          return;
        }
        const r = await api.previewEdit(a.actionId, c);
        if (!ctx.live()) return;
        if (!r.ok) {
          for (const [k, m] of Object.entries(r.errors || {})) {
            const slot =
              k === "metric" || (k === "target" && c.metric && !c.target)
                ? "targetValue"
                : k;
            (f[slot] || f.title)?.setError(m);
          }
          msg.textContent = r.message;
          return;
        }
        let conflict = false;
        const saved = await ui.confirmPreview({
          title: "Save these changes?",
          preview: r.preview,
          body: compare(r.preview.current, r.preview.proposed),
          confirmLabel: "Save changes",
          onConfirm: async () => {
            const out = await api.confirm({
              token: r.preview.token,
              idempotencyKey: "edit-" + r.preview.token.slice(0, 40),
            });
            if (out?.reason === "conflict") conflict = true;
            return out;
          },
        });
        if (saved?.ok) {
          editing = false;
          ui.toast(
            "Saved. The earlier values stay in the thread under Changes.",
            "green",
          );
          await afterSave();
        } else if (conflict) {
          msg.textContent =
            "Someone changed this action while you were editing. Reload to see their change, then edit again.";
          ui.saveState(save, "changed", {
            message: "Changed while you were editing.",
            onReload: () => afterSave(),
          });
        }
      }
      return h(
        "form",
        {
          class: "ws-card ws-edit",
          novalidate: true,
          onsubmit: submit,
          aria: { label: "Edit this action" },
        },
        h("h2", { class: "ws-card-h" }, "Edit"),
        f.title,
        f.expectedResult,
        h(
          "div",
          { class: "ws-form-grid" },
          f.ownerId,
          f.target,
          f.dueDate,
          f.checkDate,
          f.metric,
          f.targetValue,
        ),
        h(
          "div",
          { class: "ws-form-foot" },
          msg,
          ui.button("Cancel", () => {
            editing = false;
            paint();
          }),
          h(
            "button",
            { type: "submit", class: "ws-btn ws-btn-primary" },
            "Preview changes",
          ),
        ),
      );
    }
    function compare(before, after) {
      const n = data.names;
      const rows = [];
      const add = (label, b, x) => {
        if (b === x) return;
        rows.push(
          h(
            "tr",
            { class: "is-changed" },
            h("th", { scope: "row" }, label),
            h("td", null, b),
            h("td", null, x),
          ),
        );
      };
      const m = (x) => C.MEASURES[x?.measure]?.label || x?.measure || "—";
      add("Title", before.title, after.title);
      add("What done looks like", before.expectedResult, after.expectedResult);
      add(
        "Owner",
        n[before.ownerId] || before.ownerId,
        n[after.ownerId] || after.ownerId,
      );
      add("Due", ui.fmtDay(before.dueDate), ui.fmtDay(after.dueDate));
      add(
        "Check",
        before.checkDate ? ui.fmtDay(before.checkDate) : "none",
        after.checkDate ? ui.fmtDay(after.checkDate) : "none",
      );
      add("About", before.target.label, after.target.label);
      if (before.metric || after.metric) {
        add("Measure", m(before.metric), m(after.metric));
        add(
          "Target",
          String(before.metric?.target ?? "—"),
          String(after.metric?.target ?? "—"),
        );
      }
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

    async function afterSave() {
      const y = window.scrollY;
      await load();
      window.scrollTo?.(0, y);
      ui.saveState(save, "saved");
    }
    ws.pages.action.onChanges = (changed) => {
      if (!ctx.live() || !data?.ok) return;
      const mine = changed.find((c) => c.actionId === data.action.actionId);
      if (
        !mine ||
        (mine.version <= data.action.version &&
          mine.updatedBy === ctx.me.userId)
      )
        return;
      if (mine.updatedBy === ctx.me.userId && !editing) return void afterSave();
      const by = data.names[mine.updatedBy] || "someone else";
      ui.saveState(save, "changed", {
        message: "Changed by " + by + " just now.",
        onReload: () => afterSave(),
      });
    };
    await load();
  }

  ws.register("action", { title: "Action", render });
})();
