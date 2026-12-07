/*
 * Settings → WhatsApp → Templates (docs/whatsapp/PRD.md W2.1–W2.7). Lane wa-templates owns this
 * file. A list with a status filter, a builder whose values come only from the catalogue (insert
 * buttons, never typed {{1}}), a phone-style preview filled with the catalogue's samples, and the
 * approval panel. The server decides who may do what; this screen only hides what it would refuse.
 * Every value shown goes through esc(); HTML is built by concatenation, never a template literal.
 */
(function () {
  "use strict";
  if (!window.OCTA_WA) return;
  const esc = window.OCTA_WA.esc;
  const API = "/api/octa/whatsapp";
  const STATUS = {
    draft: "Draft",
    awaiting_admin: "Waiting for admin approval",
    rejected_by_admin: "Rejected by admin",
    with_meta: "With Meta",
    approved: "Approved",
    rejected_by_meta: "Rejected by Meta",
    paused: "Paused by Meta",
    disabled: "Disabled by Meta",
    retired: "Retired",
  };
  const TRAIL = {
    created: "Created",
    edited: "Edited",
    new_version: "New version started",
    submitted: "Sent for admin approval",
    approved: "Approved by admin",
    rejected: "Rejected by admin",
    sent_to_meta: "Sent to Meta",
    meta_submit_failed: "Meta did not take it",
    meta_status: "Meta's status",
    meta_quality: "Meta's quality rating",
    superseded: "Replaced by a newer version",
    retired: "Retired",
  };
  const ACTED = {
    submit: "Sent for admin approval.",
    versions: "New version started.",
    retire: "Retired.",
  };
  const LANGUAGES = [
    ["en", "English"],
    ["en_US", "English (US)"],
    ["hi", "Hindi"],
    ["te", "Telugu"],
  ];
  const DEFAULT_LIMITS = {
    body: 1024,
    headerText: 60,
    footer: 60,
    buttonText: 25,
    urlButtons: 2,
    phoneButtons: 1,
    buttons: 10,
    comment: 500,
  };

  const s = {
    panel: null,
    mode: "list",
    filter: "",
    list: null,
    listError: "",
    cat: null,
    current: null,
    draft: null,
    errors: {},
    msg: "",
    busy: false,
  };
  const byId = (id) => document.getElementById(id);
  const req = (path, options) => window.OCTA.request(API + path, options);
  const limits = () => (s.cat && s.cat.limits) || DEFAULT_LIMITS;
  const label = (status) => STATUS[status] || status || "";
  // Stored times are UTC; staff read IST (+5:30), as on the other WhatsApp tabs.
  const when = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    return (
      new Date(t + 330 * 60_000).toISOString().slice(0, 16).replace("T", " ") +
      " IST"
    );
  };

  function paint() {
    if (!s.panel) return;
    s.panel.innerHTML =
      s.mode === "edit" ? builder() : s.mode === "view" ? detail() : listView();
  }
  function fail(e) {
    const body = (e && e.body) || {};
    s.errors = body.fields || {};
    s.msg = body.message || (e && e.message) || "That didn't work.";
  }

  /* ---------- the catalogue ---------- */

  async function loadCatalogue() {
    if (s.cat) return;
    try {
      s.cat = await req("/catalogue");
    } catch {
      s.cat = null;
    }
  }
  const sampleOf = (key) => {
    const f = ((s.cat && s.cat.fields) || []).find((x) => x.key === key);
    return f ? f.sample : key;
  };

  /* ---------- list (W2.7) ---------- */

  async function loadList() {
    s.listError = "";
    try {
      const r = await req(
        "/templates" +
          (s.filter ? "?status=" + encodeURIComponent(s.filter) : ""),
      );
      s.list = r.templates || [];
    } catch (e) {
      s.list = null;
      s.listError = (e && e.message) || "The templates could not be loaded.";
    }
    if (s.mode === "list") paint();
  }

  function listView() {
    const options =
      '<option value="">All statuses</option>' +
      Object.keys(STATUS)
        .map(
          (k) =>
            '<option value="' +
            esc(k) +
            '"' +
            (k === s.filter ? " selected" : "") +
            ">" +
            esc(STATUS[k]) +
            "</option>",
        )
        .join("");
    let rows;
    if (s.list === null)
      rows = s.listError
        ? '<p class="note" role="alert">' + esc(s.listError) + "</p>"
        : '<p class="note">Loading templates…</p>';
    else if (!s.list.length)
      rows =
        '<p class="note">' +
        (s.filter ? "No template has this status." : "No templates yet.") +
        "</p>";
    else
      rows =
        '<table class="wa-tpl-table"><thead><tr><th>Name</th><th>Version</th><th>Category</th><th>Language</th><th>Our status</th><th>Meta status</th><th>Quality</th><th>Last change</th></tr></thead><tbody>' +
        s.list
          .map(
            (t) =>
              '<tr><td><button type="button" class="wa-tpl-link" onclick="OCTA_WA_TEMPLATES.open(\'' +
              esc(t.id) +
              "')\">" +
              esc(t.name) +
              "</button></td><td>v" +
              esc(t.version) +
              (t.liveVersion && t.liveVersion !== t.version
                ? ' <span class="note">(v' +
                  esc(t.liveVersion) +
                  " in use)</span>"
                : "") +
              "</td><td>" +
              esc(t.category) +
              "</td><td>" +
              esc(t.language) +
              '</td><td><span class="wa-tpl-chip wa-tpl-' +
              esc(t.status) +
              '">' +
              esc(label(t.status)) +
              "</span></td><td>" +
              esc(t.metaStatus || "—") +
              (t.metaReason ? " · " + esc(t.metaReason) : "") +
              "</td><td>" +
              esc(t.quality || "—") +
              "</td><td>" +
              esc(when(t.updatedAt)) +
              " · " +
              esc(t.updatedBy) +
              "</td></tr>",
          )
          .join("") +
        "</tbody></table>";
    return (
      '<div class="wa-tpl-bar"><label>Status <select id="wa-tpl-filter" onchange="OCTA_WA_TEMPLATES.filter(this.value)">' +
      options +
      '</select></label> <button type="button" class="btn" onclick="OCTA_WA_TEMPLATES.create()">New template</button></div>' +
      rows
    );
  }

  /* ---------- builder (W2.1–W2.3) ---------- */

  function blank() {
    return {
      name: "",
      language: "en",
      category: "utility",
      header: { type: "none" },
      body: "",
      footer: "",
      buttons: [],
    };
  }
  function fromVersion(v) {
    return {
      name: s.current.template.name,
      language: v.language,
      category: v.category,
      header:
        v.header.type === "text"
          ? { type: "text", text: v.header.text }
          : { type: v.header.type },
      body: v.body,
      footer: v.footer || "",
      buttons: v.buttons.map((b) => Object.assign({}, b)),
    };
  }
  const err = (field) =>
    s.errors[field]
      ? '<div class="wa-tpl-err" role="alert">' +
        esc(s.errors[field]) +
        "</div>"
      : "";
  const counter = (id, n, max) =>
    '<span class="wa-tpl-count' +
    (n > max ? " wa-tpl-over" : "") +
    '" id="' +
    id +
    '">' +
    esc(n) +
    " / " +
    esc(max) +
    "</span>";
  const select = (id, value, options, onchange) =>
    '<select id="' +
    id +
    '" onchange="' +
    onchange +
    '">' +
    options
      .map(
        ([v, text]) =>
          '<option value="' +
          esc(v) +
          '"' +
          (v === value ? " selected" : "") +
          ">" +
          esc(text) +
          "</option>",
      )
      .join("") +
    "</select>";

  function builder() {
    const d = s.draft;
    const L = limits();
    const isNew = !s.current;
    const last = s.current && s.current.template.versions.at(-1);
    const nextNote =
      last &&
      ["approved", "rejected_by_meta", "paused", "disabled"].includes(
        last.status,
      )
        ? '<p class="note">Saving starts version ' +
          esc(last.version + 1) +
          " (sent to Meta as " +
          esc(s.current.template.name + "_v" + (last.version + 1)) +
          "). Version " +
          esc(last.version) +
          " stays in use until the new one is approved.</p>"
        : "";
    const fields = ((s.cat && s.cat.fields) || [])
      .map(
        (f) =>
          '<button type="button" class="wa-tpl-insert" title="Sample: ' +
          esc(f.sample) +
          '" onclick="OCTA_WA_TEMPLATES.insert(\'' +
          esc(f.key) +
          "')\">+ " +
          esc(f.label) +
          "</button>",
      )
      .join("");
    const urlCount = d.buttons.filter((b) => b.type === "url").length;
    const phoneCount = d.buttons.filter((b) => b.type === "phone").length;
    const suffixOptions = [["", "No page value"]].concat(
      ((s.cat && s.cat.suffixFields) || []).map((k) => [k, "+ " + sampleOf(k)]),
    );
    const buttons = d.buttons
      .map((b, i) => {
        const at = "buttons." + i + ".";
        return (
          '<div class="wa-tpl-button"><strong>' +
          (b.type === "url"
            ? "Link button"
            : b.type === "quick_reply"
              ? "Reply button"
              : "Phone button") +
          '</strong> <label>Text <input id="wa-tpl-btn-text-' +
          i +
          '" maxlength="40" value="' +
          esc(b.text) +
          '" oninput="OCTA_WA_TEMPLATES.setButton(' +
          i +
          ",'text',this.value)\"></label> " +
          counter("wa-tpl-count-btn-" + i, b.text.length, L.buttonText) +
          err(at + "text") +
          (b.type === "url"
            ? '<label>Opens <input id="wa-tpl-btn-url-' +
              i +
              '" value="' +
              esc(b.url) +
              '" oninput="OCTA_WA_TEMPLATES.setButton(' +
              i +
              ",'url',this.value)\"></label> " +
              "<label>Page value " +
              select(
                "wa-tpl-btn-suffix-" + i,
                b.suffixField || "",
                suffixOptions,
                "OCTA_WA_TEMPLATES.setButton(" +
                  i +
                  ",'suffixField',this.value)",
              ) +
              "</label>" +
              err(at + "url") +
              err(at + "suffixField")
            : b.type === "quick_reply"
              ? '<span class="note">A tap sends this text back as a reply.</span>'
              : '<label>Number <input id="wa-tpl-btn-phone-' +
                i +
                '" value="' +
                esc(b.phone) +
                '" placeholder="+914012345678" oninput="OCTA_WA_TEMPLATES.setButton(' +
                i +
                ",'phone',this.value)\"></label>" +
                err(at + "phone")) +
          ' <button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.removeButton(' +
          i +
          ')">Remove</button></div>'
        );
      })
      .join("");
    const headerType = d.header.type;
    return (
      '<div class="wa-tpl-head"><button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.back()">← Back</button> <h3>' +
      (isNew ? "New template" : "Edit " + esc(s.current.template.name)) +
      "</h3></div>" +
      nextNote +
      '<div class="wa-tpl-builder"><div class="wa-tpl-form">' +
      (isNew
        ? '<label>Name <input id="wa-tpl-name" value="' +
          esc(d.name) +
          '" placeholder="unit_daily_alert" oninput="OCTA_WA_TEMPLATES.set(\'name\',this.value)"></label><div class="note">Lowercase letters, digits and underscores.</div>' +
          err("name")
        : "") +
      "<label>Language " +
      select(
        "wa-tpl-language",
        d.language,
        LANGUAGES,
        "OCTA_WA_TEMPLATES.set('language',this.value)",
      ) +
      "</label>" +
      err("language") +
      " <label>Category " +
      select(
        "wa-tpl-category",
        d.category,
        [
          ["utility", "Utility"],
          ["marketing", "Marketing"],
        ],
        "OCTA_WA_TEMPLATES.set('category',this.value)",
      ) +
      "</label>" +
      err("category") +
      "<label>Header " +
      select(
        "wa-tpl-header",
        headerType,
        [
          ["none", "None"],
          ["text", "Text"],
          ["document", "Document (PDF report)"],
          ["image", "Image"],
        ],
        "OCTA_WA_TEMPLATES.setHeader(this.value)",
      ) +
      "</label>" +
      (headerType === "text"
        ? '<input id="wa-tpl-header-text" maxlength="80" value="' +
          esc(d.header.text || "") +
          '" oninput="OCTA_WA_TEMPLATES.set(\'header.text\',this.value)"> ' +
          counter(
            "wa-tpl-count-header",
            (d.header.text || "").length,
            L.headerText,
          )
        : "") +
      err("header.text") +
      '<label for="wa-tpl-body">Message</label><div class="wa-tpl-inserts" aria-label="Insert a value">' +
      fields +
      '</div><textarea id="wa-tpl-body" rows="6" oninput="OCTA_WA_TEMPLATES.set(\'body\',this.value)">' +
      esc(d.body) +
      "</textarea>" +
      counter("wa-tpl-count-body", d.body.length, L.body) +
      '<div class="note">Values go in with the buttons above; totals and rates only, never patient details.</div>' +
      err("body") +
      '<label>Footer <input id="wa-tpl-footer" maxlength="80" value="' +
      esc(d.footer) +
      '" oninput="OCTA_WA_TEMPLATES.set(\'footer\',this.value)"></label> ' +
      counter("wa-tpl-count-footer", d.footer.length, L.footer) +
      err("footer") +
      '<div class="wa-tpl-buttons">' +
      buttons +
      err("buttons") +
      (urlCount < L.urlButtons
        ? '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.addButton(\'url\')">+ Link button</button> '
        : "") +
      (phoneCount < L.phoneButtons
        ? '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.addButton(\'phone\')">+ Phone button</button> '
        : "") +
      (d.buttons.length < (L.buttons || 10)
        ? '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.addButton(\'quick_reply\')">+ Add reply button</button>'
        : "") +
      '</div><div class="wa-tpl-actions"><button type="button" class="btn" id="wa-tpl-save" onclick="OCTA_WA_TEMPLATES.save()"' +
      (s.busy ? " disabled" : "") +
      '>Save draft</button> <span class="note" role="alert" id="wa-tpl-msg">' +
      esc(s.msg) +
      '</span></div></div><div class="wa-tpl-phone" aria-label="Preview with sample values"><div class="wa-tpl-screen" id="wa-tpl-preview">' +
      preview(d) +
      "</div></div></div>"
    );
  }

  /** The message as a phone shows it, values filled with the catalogue's samples (W2.3). */
  function preview(d) {
    const fill = (text) =>
      esc(text)
        .replace(
          /\{\{\s*([a-z0-9_]+)\s*\}\}/g,
          (_m, key) => "<b>" + esc(sampleOf(key)) + "</b>",
        )
        .replace(/\n/g, "<br>");
    const head =
      d.header.type === "text" && d.header.text
        ? '<div class="wa-tpl-bh">' + esc(d.header.text) + "</div>"
        : d.header.type === "document"
          ? '<div class="wa-tpl-media">PDF report</div>'
          : d.header.type === "image"
            ? '<div class="wa-tpl-media">Image</div>'
            : "";
    const buttons = d.buttons
      .map(
        (b) =>
          '<div class="wa-tpl-pbtn">' +
          (b.type === "url" ? "↗ " : b.type === "quick_reply" ? "↩ " : "✆ ") +
          esc(
            b.text ||
              (b.type === "url"
                ? "Link"
                : b.type === "quick_reply"
                  ? "Reply"
                  : "Call"),
          ) +
          "</div>",
      )
      .join("");
    return (
      '<div class="wa-tpl-bubble">' +
      head +
      '<div class="wa-tpl-bb">' +
      (d.body
        ? fill(d.body)
        : '<span class="note">Your message appears here.</span>') +
      "</div>" +
      (d.footer ? '<div class="wa-tpl-bf">' + esc(d.footer) + "</div>" : "") +
      "</div>" +
      buttons
    );
  }

  /** Refreshes the counters and the preview without redrawing the form, so typing keeps focus. */
  function refresh() {
    const d = s.draft;
    const L = limits();
    const setCount = (id, n, max) => {
      const el = byId(id);
      if (!el) return;
      el.textContent = n + " / " + max;
      if (el.classList) el.classList.toggle("wa-tpl-over", n > max);
    };
    setCount("wa-tpl-count-body", d.body.length, L.body);
    setCount("wa-tpl-count-footer", d.footer.length, L.footer);
    if (d.header.type === "text")
      setCount(
        "wa-tpl-count-header",
        (d.header.text || "").length,
        L.headerText,
      );
    d.buttons.forEach((b, i) =>
      setCount("wa-tpl-count-btn-" + i, b.text.length, L.buttonText),
    );
    const p = byId("wa-tpl-preview");
    if (p) p.innerHTML = preview(d);
  }

  function content(d) {
    const out = {
      language: d.language,
      category: d.category,
      header:
        d.header.type === "text"
          ? { type: "text", text: d.header.text || "" }
          : { type: d.header.type },
      body: d.body,
      buttons: d.buttons.map((b) =>
        b.type === "url"
          ? Object.assign(
              { type: "url", text: b.text, url: b.url },
              b.suffixField ? { suffixField: b.suffixField } : {},
            )
          : b.type === "quick_reply"
            ? { type: "quick_reply", text: b.text }
            : { type: "phone", text: b.text, phone: b.phone },
      ),
    };
    if (d.footer.trim()) out.footer = d.footer;
    return out;
  }

  /* ---------- one template: status, versions, approval (W2.4–W2.7) ---------- */

  function detail() {
    const c = s.current;
    const t = c.template;
    const you = c.you;
    const last = t.versions.at(-1);
    const status = t.retiredAt ? "retired" : last.status;
    const actions = [];
    if (you.canEdit)
      actions.push(
        '<button type="button" class="btn" onclick="OCTA_WA_TEMPLATES.edit()">' +
          (you.canNewVersion ? "Edit as a new version" : "Edit") +
          "</button>",
      );
    if (you.canSubmit)
      actions.push(
        '<button type="button" class="btn" onclick="OCTA_WA_TEMPLATES.act(\'submit\')">Send for admin approval</button>',
      );
    if (you.canNewVersion)
      actions.push(
        '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.act(\'versions\')">New version</button>',
      );
    if (you.canRefresh)
      actions.push(
        '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.refreshStatus()">Refresh status</button>',
      );
    if (you.canRetire)
      actions.push(
        '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.retire()">Retire</button>',
      );
    let approval = "";
    if (!t.retiredAt && last.status === "awaiting_admin") {
      approval = you.canDecide
        ? '<div class="wa-tpl-approval" id="wa-tpl-approval"><h4>Approval</h4>' +
          (last.submitError
            ? '<p class="wa-tpl-err">Meta did not take it last time (' +
              esc(last.submitError) +
              "). Approve again to retry.</p>"
            : "") +
          '<label for="wa-tpl-comment">Comment (needed to reject)</label><textarea id="wa-tpl-comment" rows="2" maxlength="500"></textarea>' +
          err("comment") +
          '<button type="button" class="btn" onclick="OCTA_WA_TEMPLATES.decide(\'approve\')">Approve and send to Meta</button> ' +
          '<button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.decide(\'reject\')">Reject</button></div>'
        : '<p class="note" id="wa-tpl-approval">Waiting for an admin\'s approval.' +
          (last.submitError
            ? " Meta did not take it last time (" + esc(last.submitError) + ")."
            : "") +
          "</p>";
    }
    const versions = t.versions
      .slice()
      .reverse()
      .map(
        (v) =>
          "<tr><td>v" +
          esc(v.version) +
          "</td><td>" +
          esc(v.metaName) +
          '</td><td><span class="wa-tpl-chip wa-tpl-' +
          esc(v.status) +
          '">' +
          esc(label(v.status)) +
          "</span></td><td>" +
          esc(v.metaStatus || "—") +
          (v.metaReason ? " · " + esc(v.metaReason) : "") +
          "</td><td>" +
          esc(v.quality || "—") +
          "</td><td>" +
          esc(v.madeBy) +
          "</td><td>" +
          esc(v.decidedBy || "—") +
          (v.decisionComment ? ": " + esc(v.decisionComment) : "") +
          "</td></tr>",
      )
      .join("");
    const trail = c.trail
      .slice()
      .reverse()
      .map(
        (e) =>
          "<li>" +
          esc(when(e.at)) +
          " · " +
          esc(e.by) +
          " · " +
          esc(TRAIL[e.action] || e.action) +
          " (v" +
          esc(e.version) +
          ")" +
          (e.status ? " → " + esc(label(e.status)) : "") +
          (e.reason ? " · " + esc(e.reason) : "") +
          (e.comment ? ": " + esc(e.comment) : "") +
          "</li>",
      )
      .join("");
    return (
      '<div class="wa-tpl-head"><button type="button" class="btn ghost" onclick="OCTA_WA_TEMPLATES.back()">← Back</button> <h3>' +
      esc(t.name) +
      '</h3> <span class="wa-tpl-chip wa-tpl-' +
      esc(status) +
      '" id="wa-tpl-status">' +
      esc(label(status)) +
      "</span></div>" +
      '<p class="note">Meta status: ' +
      esc(last.metaStatus || "not sent yet") +
      (last.metaReason ? " · reason: " + esc(last.metaReason) : "") +
      " · quality: " +
      esc(last.quality || "not rated yet") +
      "</p>" +
      '<div class="wa-tpl-builder"><div class="wa-tpl-form"><div class="wa-tpl-actions">' +
      actions.join(" ") +
      ' <span class="note" role="alert" id="wa-tpl-msg">' +
      esc(s.msg) +
      "</span></div>" +
      approval +
      '<h4>Versions</h4><table class="wa-tpl-table"><thead><tr><th>Version</th><th>Name at Meta</th><th>Our status</th><th>Meta status</th><th>Quality</th><th>Made by</th><th>Decided by</th></tr></thead><tbody>' +
      versions +
      '</tbody></table><h4>Trail</h4><ul class="wa-tpl-trail">' +
      trail +
      '</ul></div><div class="wa-tpl-phone" aria-label="Preview of the latest version"><div class="wa-tpl-screen">' +
      preview(fromVersion(last)) +
      "</div></div></div>"
    );
  }

  async function run(fn) {
    if (s.busy) return;
    s.busy = true;
    s.msg = "";
    s.errors = {};
    try {
      await fn();
    } catch (e) {
      fail(e);
    }
    s.busy = false;
    paint();
  }

  window.OCTA_WA_TEMPLATES = {
    preview,
    filter(value) {
      s.filter = value in STATUS ? value : "";
      s.list = null;
      paint();
      void loadList();
    },
    create() {
      s.current = null;
      s.draft = blank();
      s.errors = {};
      s.msg = "";
      s.mode = "edit";
      paint();
    },
    open(id) {
      return run(async () => {
        s.current = await req("/templates/" + encodeURIComponent(id));
        s.mode = "view";
      });
    },
    back() {
      s.errors = {};
      s.msg = "";
      if (s.mode === "edit" && s.current) s.mode = "view";
      else {
        s.mode = "list";
        s.current = null;
        void loadList();
      }
      paint();
    },
    edit() {
      if (!s.current) return;
      s.draft = fromVersion(s.current.template.versions.at(-1));
      s.errors = {};
      s.msg = "";
      s.mode = "edit";
      paint();
    },
    set(field, value) {
      if (!s.draft) return;
      if (field === "header.text") s.draft.header.text = String(value);
      else s.draft[field] = String(value);
      refresh();
    },
    setHeader(type) {
      if (!s.draft) return;
      s.draft.header =
        type === "text"
          ? { type: "text", text: s.draft.header.text || "" }
          : { type };
      paint();
    },
    insert(key) {
      if (!s.draft) return;
      const token = "{{" + key + "}}";
      const box = byId("wa-tpl-body");
      const text = s.draft.body;
      const at =
        box && typeof box.selectionStart === "number" && box.value === text
          ? box.selectionStart
          : text.length;
      s.draft.body = text.slice(0, at) + token + text.slice(at);
      if (box) {
        box.value = s.draft.body;
        if (box.focus) box.focus();
        if (box.setSelectionRange)
          box.setSelectionRange(at + token.length, at + token.length);
      }
      refresh();
    },
    addButton(type) {
      if (!s.draft) return;
      const base = (s.cat && s.cat.linkBase) || "";
      s.draft.buttons.push(
        type === "url"
          ? { type: "url", text: "", url: base ? base + "/" : "" }
          : type === "quick_reply"
            ? { type: "quick_reply", text: "" }
            : { type: "phone", text: "", phone: "" },
      );
      paint();
    },
    setButton(i, field, value) {
      const b = s.draft && s.draft.buttons[i];
      if (!b) return;
      if (field === "suffixField" && !value) delete b.suffixField;
      else b[field] = String(value);
      refresh();
    },
    removeButton(i) {
      if (!s.draft) return;
      s.draft.buttons.splice(i, 1);
      paint();
    },
    save() {
      return run(async () => {
        const body = content(s.draft);
        s.current = s.current
          ? await req(
              "/templates/" + encodeURIComponent(s.current.template.id),
              {
                method: "PUT",
                body: JSON.stringify({
                  value: body,
                  expectedVersion: s.current.version,
                }),
              },
            )
          : await req("/templates", {
              method: "POST",
              body: JSON.stringify(Object.assign({ name: s.draft.name }, body)),
            });
        s.mode = "view";
        s.msg = "Saved.";
      });
    },
    act(path) {
      return run(async () => {
        s.current = await req(
          "/templates/" +
            encodeURIComponent(s.current.template.id) +
            "/" +
            path,
          {
            method: "POST",
            body: JSON.stringify({ expectedVersion: s.current.version }),
          },
        );
        s.msg = ACTED[path] || "";
      });
    },
    decide(decision) {
      const box = byId("wa-tpl-comment");
      const comment = box && box.value ? String(box.value) : "";
      return run(async () => {
        const id = s.current.template.id;
        try {
          s.current = await req(
            "/templates/" + encodeURIComponent(id) + "/" + decision,
            {
              method: "POST",
              body: JSON.stringify(
                Object.assign(
                  { expectedVersion: s.current.version },
                  comment ? { comment } : {},
                ),
              ),
            },
          );
          s.msg =
            decision === "approve" ? "Approved and sent to Meta." : "Rejected.";
        } catch (e) {
          // Meta's refusal leaves it waiting; show the template as it now stands.
          if (e && e.status === 502)
            s.current = await req("/templates/" + encodeURIComponent(id));
          throw e;
        }
      });
    },
    refreshStatus() {
      return run(async () => {
        s.current = await req(
          "/templates/" +
            encodeURIComponent(s.current.template.id) +
            "/refresh",
          { method: "POST", body: "{}" },
        );
        s.msg = "Status refreshed from Meta.";
      });
    },
    retire() {
      if (
        typeof window.confirm === "function" &&
        !window.confirm("Retire this template? Nothing can send it again.")
      )
        return;
      return this.act("retire");
    },
  };

  window.OCTA_WA.registerWaTab("templates", (panel) => {
    s.panel = panel;
    paint();
    void loadCatalogue().then(() => {
      if (s.mode === "edit") paint();
    });
    if (s.mode === "list") void loadList();
  });
})();
