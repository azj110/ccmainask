/* global window, crypto, clearTimeout, setTimeout */
/*
 * Raise action (lane am-workspace, Flow 1.1, US-1.1 – US-1.3). A form with the owner picker
 * limited to the unit, the verification kind, a metric picker when the data checks it, then a
 * preview that shows warnings (near-duplicate, unit cap) before anything is recorded.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const C = api.constants;

  const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : "k-" + Date.now() + "-" + Math.random().toString(36).slice(2);

  /** The action as it will be recorded, for the preview dialog (also used by the review pack). */
  function actionCard(p, names, units) {
    const m = p.metric;
    const meta = m ? C.MEASURES[m.measure] : null;
    const rows = [
      ["Title", p.title],
      ["What done looks like", p.expectedResult],
      ["Owner", names[p.ownerId] || p.ownerId],
      ["Unit", units[p.unitKey] || p.unitKey],
      ["About", p.target?.label],
      ["Type", ui.TYPES[p.type]],
      ["Due", ui.fmtLong(p.dueDate)],
      [
        "How done is proven",
        p.verification === "data"
          ? "Checked on data: " + (meta?.label || m?.measure)
          : "You confirm from the owner's evidence",
      ],
    ];
    if (m) {
      rows.push([
        "Baseline",
        m.baseline == null
          ? ui.unknown("no baseline yet")
          : m.baseline + (meta?.unit || ""),
      ]);
      rows.push(["Target", m.target + (meta?.unit || "")]);
    }
    if (p.checkDate) rows.push(["Check date", ui.fmtLong(p.checkDate)]);
    return h(
      "div",
      { class: "ws-card ws-preview-card" },
      h(
        "div",
        { class: "ws-chips" },
        ui.statusChip("proposed"),
        h(
          "span",
          { class: "ws-sub" },
          "The owner is told and accepts or rejects it.",
        ),
      ),
      h(
        "dl",
        { class: "ws-dl" },
        rows.map(([k, v]) => [h("dt", null, k), h("dd", null, v)]),
      ),
    );
  }

  async function render(ctx) {
    const parentId = ctx.query.get("parent");
    const [people0, targets] = await Promise.all([api.people(), api.targets()]);
    let parent = null;
    if (parentId) {
      const r = await api.getAction(parentId);
      if (r.ok) parent = r.action;
    }
    if (!ctx.live()) return;
    // --- am-actions-ux --- a child needs the parent's add_child; a fresh raise needs a leader
    if (parentId ? !parent?.allowed?.includes("add_child") : !ctx.me.isLeader) {
      ctx.setTitle("Can't add an action here");
      ctx.paint(
        ui.emptyState({
          title: parentId
            ? "You can't add a child action to this one."
            : "Raising actions is for leaders.",
          detail: parentId
            ? "Only its owner, people with a team under them and leaders add child actions, while it is open."
            : "Ask your unit head to raise it, or add a child action to one you own.",
          action: ui.link(
            parent ? "Back to the action" : "Go to My day",
            parent ? "#ws/action/" + parent.actionId : "#ws/day",
            "ws-btn",
          ),
        }),
      );
      return;
    }
    const q = (k) => ctx.query.get(k) || "";
    const draftKey = "ws-raise-draft:" + ctx.me.userId + ":" + (parentId || "");
    // --- end am-actions-ux ---
    const names = Object.fromEntries(people0.map((p) => [p.userId, p.name]));
    const unitKeys = Object.keys(ctx.units);
    const today = ctx.today;

    const title = h("input", {
      type: "text",
      class: "ws-input",
      maxlength: "200",
      autocomplete: "off",
    });
    const expected = h("textarea", {
      class: "ws-input ws-textarea",
      rows: "3",
      maxlength: "1000",
    });
    const type = ui.select(
      Object.entries(ui.TYPES),
      parent?.type || (ui.TYPES[q("type")] ? q("type") : "performance"),
    );
    const unit = ui.select(
      unitKeys.map((k) => [k, ctx.units[k]]),
      parent?.unitKey ||
        (unitKeys.includes(q("unit")) ? q("unit") : unitKeys[0]),
    );
    if (parent) unit.disabled = true;
    const owner = h("select", { class: "ws-input" });
    const target = h("select", { class: "ws-input" });
    const verifyName = "ws-verify";
    const vData = h("input", {
      type: "radio",
      name: verifyName,
      value: "data",
      checked: true,
    });
    const vRaiser = h("input", {
      type: "radio",
      name: verifyName,
      value: "raiser",
    });
    const measure = ui.select(
      Object.entries(C.MEASURES).map(([k, v]) => [k, v.label]),
      C.MEASURES[q("measure")]
        ? q("measure")
        : parent?.metric?.measure || "op_to_ip_pct",
    );
    const baselineOut = h("output", {
      class: "ws-baseline",
      aria: { live: "polite" },
    });
    const targetValue = h("input", {
      type: "number",
      step: "0.1",
      class: "ws-input",
      inputmode: "decimal",
    });
    const due = h("input", {
      type: "date",
      class: "ws-input",
      min: today,
      value: api.addDays(today, 14),
    });
    const check = h("input", {
      type: "date",
      class: "ws-input",
      min: today,
      value: api.addDays(today, 30),
    });
    let baseline = null;

    const f = {
      title: ui.field(
        "Title",
        title,
        "Short and specific: what changes, where, by how much.",
      ),
      expectedResult: ui.field(
        "What done looks like",
        expected,
        "In your words. The owner and the check both read this.",
      ),
      type: ui.field("Type", type),
      unitKey: ui.field(
        "Unit",
        unit,
        parent ? "Same unit as the parent action." : null,
      ),
      ownerId: ui.field("Owner", owner, "Only people in this unit."),
      target: ui.field(
        "About",
        target,
        "A unit, specialty, doctor, SLM or lead list. Never a patient.",
      ),
      metric: ui.field("Measure", measure),
      targetValue: ui.field("Target value", targetValue),
      dueDate: ui.field("Due date", due),
      checkDate: ui.field(
        "Check date",
        check,
        "When the server checks the data. Conversion needs a mature 90-day window.",
      ),
    };
    const verify = h(
      "fieldset",
      { class: "ws-fieldset" },
      h("legend", { class: "ws-label" }, "How is done proven?"),
      h(
        "label",
        { class: "ws-radio" },
        vData,
        h(
          "span",
          null,
          h("b", null, "Checked on data. "),
          "The server measures it on the check date.",
        ),
      ),
      h(
        "label",
        { class: "ws-radio" },
        vRaiser,
        h(
          "span",
          null,
          h("b", null, "I confirm. "),
          "The data can't show it; I confirm from the owner's evidence.",
        ),
      ),
    );
    const baselineField = h(
      "div",
      { class: "ws-field" },
      h(
        "span",
        { class: "ws-label", id: "ws-baseline-l" },
        "Baseline from Command Center",
      ),
      baselineOut,
    );
    baselineOut.setAttribute("aria-labelledby", "ws-baseline-l");
    const metricBox = h(
      "div",
      { class: "ws-form-grid ws-metric-box" },
      f.metric,
      baselineField,
      f.targetValue,
      f.checkDate,
    );

    async function fillOwners() {
      const list = await api.people(unit.value);
      const keep = owner.value;
      owner.replaceChildren(
        h("option", { value: "" }, "Choose…"),
        ...list
          .filter(
            (p) => p.userId !== ctx.me.userId || ctx.me.role === "unit-head",
          )
          .map((p) =>
            h(
              "option",
              { value: p.userId },
              p.name + " · " + (ui.ROLES[p.role] || p.role),
            ),
          ),
      );
      if (list.some((p) => p.userId === keep)) owner.value = keep;
      else if (list.some((p) => p.userId === q("owner")))
        owner.value = q("owner");
    }
    function fillTargets() {
      const keep = target.value;
      target.replaceChildren(
        h("option", { value: "" }, "Choose…"),
        ...targets
          .filter((t) => t.kind !== "unit" || t.key === unit.value)
          .map((t) =>
            h(
              "option",
              { value: t.kind + ":" + t.key },
              t.label + (t.kind === "unit" ? " (whole unit)" : ""),
            ),
          ),
      );
      if ([...target.options].some((o) => o.value === keep))
        target.value = keep;
      else if (
        q("target") &&
        [...target.options].some((o) => o.value === q("target"))
      )
        target.value = q("target"); // am-actions-ux: prefilled from the page it was raised from
      else if (parent)
        target.value = parent.target.kind + ":" + parent.target.key;
    }
    async function fillBaseline() {
      baselineOut.replaceChildren(ui.loading("Reading…"));
      const [kind, key] = target.value.split(":");
      const r = await api.baselineFor(
        measure.value,
        unit.value,
        key || unit.value,
      );
      baseline = r.value;
      baselineOut.replaceChildren(
        r.value == null
          ? ui.unknown(r.reason)
          : h("b", null, r.value + (C.MEASURES[measure.value]?.unit || "")),
        r.value == null
          ? null
          : h(
              "span",
              { class: "ws-sub" },
              " · " +
                (kind
                  ? "for " + target.selectedOptions[0]?.textContent
                  : "for the unit"),
            ),
      );
    }
    function syncVerify() {
      metricBox.hidden = !vData.checked;
    }
    unit.addEventListener("change", () => {
      void fillOwners();
      fillTargets();
      void fillBaseline();
    });
    target.addEventListener("change", () => void fillBaseline());
    measure.addEventListener("change", () => void fillBaseline());
    vData.addEventListener("change", syncVerify);
    vRaiser.addEventListener("change", syncVerify);
    due.addEventListener("change", () => {
      if (check.value && check.value < due.value)
        check.value = api.addDays(due.value, 14);
    });

    function draft() {
      const [kind, key] = target.value.split(":");
      const t = targets.find((x) => x.kind === kind && x.key === key);
      const verification = vData.checked ? "data" : "raiser";
      return {
        title: title.value,
        expectedResult: expected.value,
        type: type.value,
        unitKey: unit.value,
        ownerId: owner.value,
        target: t || null,
        verification,
        metric:
          verification === "data"
            ? {
                measure: measure.value,
                baseline,
                target:
                  targetValue.value === "" ? null : Number(targetValue.value),
              }
            : null,
        dueDate: due.value,
        checkDate: verification === "data" ? check.value : null,
        parentId: parent?.actionId || null,
      };
    }
    const formMsg = h("p", { class: "ws-field-err", role: "alert" });
    async function preview(e) {
      e?.preventDefault();
      formMsg.textContent = "";
      for (const x of Object.values(f)) x.setError("");
      const d = draft();
      const r = await api.previewRaise(d);
      if (!ctx.live()) return;
      if (!r.ok) {
        const errs = r.errors || {};
        for (const [k, msg] of Object.entries(errs))
          (
            f[k === "metric" && d.metric?.measure ? "targetValue" : k] ||
            f.title
          ).setError(msg);
        formMsg.textContent = r.message;
        const first = Object.keys(errs)[0];
        (f[first]?.querySelector("input,select,textarea") || title).focus();
        return;
      }
      const key = newKey();
      const saved = await ui.confirmPreview({
        title: parent ? "Add this child action?" : "Raise this action?",
        preview: r.preview,
        body: h(
          "div",
          null,
          r.duplicates?.length
            ? h(
                "p",
                { class: "ws-hint" },
                "Open the look-alike first if you want to compare: ",
                r.duplicates.map((x, i) => [
                  i ? ", " : "",
                  ui.link(x.actionId, "#ws/action/" + x.actionId),
                ]),
              )
            : null,
          actionCard(r.preview.proposed, names, ctx.units),
        ),
        confirmLabel: parent ? "Add child action" : "Raise action",
        onConfirm: () =>
          api.confirm({ token: r.preview.token, idempotencyKey: key }),
      });
      if (saved?.ok) {
        clearDraft();
        ui.toast(
          "Raised " +
            saved.result.actionId +
            ". " +
            (names[saved.result.ownerId] || "The owner") +
            " is told and asked to accept.",
          "green",
        );
        ws.go("action", saved.result.actionId);
      }
    }
    // --- am-actions-ux --- a draft in this browser only (the ledger records actions, not drafts)
    const store = (() => {
      try {
        return window.localStorage;
      } catch {
        return null;
      }
    })();
    const draftNote = h("p", {
      class: "ws-hint ws-draft-note",
      role: "status",
    });
    function saveDraft() {
      if (!store) return;
      const d = {
        title: title.value,
        expectedResult: expected.value,
        type: type.value,
        unitKey: unit.value,
        ownerId: owner.value,
        target: target.value,
        verification: vData.checked ? "data" : "raiser",
        measure: measure.value,
        targetValue: targetValue.value,
        dueDate: due.value,
        checkDate: check.value,
        savedAt: new Date().toISOString(),
      };
      if (!d.title.trim() && !d.expectedResult.trim()) return clearDraft();
      try {
        store.setItem(draftKey, JSON.stringify(d));
        draftNote.replaceChildren(
          "Draft kept in this browser. ",
          ui.button("Discard draft", discardDraft, { small: true }),
        );
      } catch {
        /* storage full or blocked: no draft */
      }
    }
    function clearDraft() {
      store?.removeItem(draftKey);
      draftNote.replaceChildren();
    }
    function discardDraft() {
      clearDraft();
      title.value = "";
      expected.value = "";
      q("title") && (title.value = q("title"));
      ui.toast("Draft discarded.");
      title.focus();
    }
    function readDraft() {
      try {
        return JSON.parse(store?.getItem(draftKey) || "null");
      } catch {
        return null;
      }
    }
    async function restoreDraft(d) {
      title.value = d.title || "";
      expected.value = d.expectedResult || "";
      if (ui.TYPES[d.type]) type.value = d.type;
      if (!parent && unitKeys.includes(d.unitKey)) unit.value = d.unitKey;
      await fillOwners();
      if ([...owner.options].some((o) => o.value === d.ownerId))
        owner.value = d.ownerId;
      fillTargets();
      if ([...target.options].some((o) => o.value === d.target))
        target.value = d.target;
      vData.checked = d.verification !== "raiser";
      vRaiser.checked = d.verification === "raiser";
      if (C.MEASURES[d.measure]) measure.value = d.measure;
      targetValue.value = d.targetValue || "";
      if (d.dueDate >= today) due.value = d.dueDate;
      if (d.checkDate >= today) check.value = d.checkDate;
      syncVerify();
      draftNote.replaceChildren(
        "Your draft from " + ui.fmtTime(d.savedAt, today) + " is back. ",
        ui.button("Discard draft", discardDraft, { small: true }),
      );
    }
    if (q("title")) title.value = q("title");
    let draftTimer;
    // --- end am-actions-ux ---
    const form = h(
      "form",
      {
        class: "ws-form",
        oninput: () => {
          clearTimeout(draftTimer);
          draftTimer = setTimeout(saveDraft, 400);
        },
        onchange: () => saveDraft(),
        novalidate: true,
        onsubmit: preview,
        aria: { label: parent ? "Add a child action" : "Raise an action" },
      },
      parent
        ? ui.banner({
            tone: "neutral",
            title: "Child of " + parent.actionId + ":",
            text: parent.title,
          })
        : h(
            "p",
            { class: "ws-lede" },
            "Say who, what, by when and how it will be checked. You'll see it before it is recorded.",
          ),
      h(
        "div",
        { class: "ws-card" },
        h("h2", { class: "ws-card-h" }, "The action"),
        f.title,
        f.expectedResult,
        h(
          "div",
          { class: "ws-form-grid" },
          f.type,
          f.unitKey,
          f.ownerId,
          f.target,
        ),
      ),
      h(
        "div",
        { class: "ws-card" },
        h("h2", { class: "ws-card-h" }, "Dates and check"),
        h("div", { class: "ws-form-grid" }, f.dueDate),
        verify,
        metricBox,
      ),
      draftNote,
      h(
        "div",
        { class: "ws-form-foot" },
        formMsg,
        ui.link(
          "Cancel",
          parent ? "#ws/action/" + parent.actionId : "#ws/day",
          "ws-btn",
        ),
        h(
          "button",
          { type: "submit", class: "ws-btn ws-btn-primary" },
          "Preview",
        ),
      ),
    );
    ctx.setTitle(parent ? "Add child action" : "Raise action");
    await fillOwners();
    fillTargets();
    syncVerify();
    const kept = readDraft();
    if (kept) await restoreDraft(kept);
    ctx.paint(form);
    void fillBaseline();
  }

  ws.actionCard = actionCard;
  ws.register("raise", {
    title: "Raise action",
    // am-actions-ux: a child action is open to anyone the parent offers "add_child" to (checked in render).
    allow: (me, query) => me.isLeader || !!query?.get?.("parent"),
    render,
  });
})();
