/* Ask Command Center: chat drawer with two modes, a Rules view, and analyst access for admins. */
(function () {
  "use strict";
  var base = "/uat";
  var history = [];
  var mode = "command-center";
  var busy = false;
  var info = null;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      node.setAttribute(k, attrs[k]);
    });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function call(path, method, body) {
    var mutation = method && method !== "GET";
    return fetch(base + path, {
      method: method || "GET",
      credentials: "include",
      headers: mutation
        ? {
            "Content-Type": "application/json",
            "x-aster-csrf": "governed-mutation",
          }
        : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      if (r.status === 204) return { ok: true, status: 204, body: null };
      return r
        .json()
        .catch(function () {
          return null;
        })
        .then(function (b) {
          return { ok: r.ok, status: r.status, body: b };
        });
    });
  }

  var css =
    "#ask-btn{position:fixed;right:20px;bottom:20px;z-index:60;border:0;border-radius:24px;padding:11px 18px;background:#1f4fd1;color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.18);cursor:pointer}" +
    "#ask-panel{position:fixed;right:20px;bottom:76px;z-index:61;width:min(460px,calc(100vw - 32px));height:min(640px,calc(100vh - 110px));background:#fff;color:#1c2330;border-radius:14px;box-shadow:0 10px 32px rgba(0,0,0,.22);display:none;flex-direction:column;font:14px system-ui,sans-serif;overflow:hidden}" +
    "#ask-panel.open{display:flex}#ask-head{padding:10px 12px;border-bottom:1px solid #e6e8ee;display:flex;align-items:center;gap:6px;flex-wrap:wrap}" +
    "#ask-head b{flex:1;min-width:120px}#ask-head select,#ask-head button{font:13px system-ui;padding:4px 8px;border:1px solid #c9ced8;border-radius:6px;background:#fff;color:inherit;cursor:pointer}" +
    "#ask-log,#ask-side{flex:1;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}#ask-side{display:none}" +
    "#ask-panel.side #ask-log,#ask-panel.side #ask-form{display:none}#ask-panel.side #ask-side{display:flex}" +
    ".ask-q{align-self:flex-end;background:#eef2fd;padding:8px 11px;border-radius:10px;max-width:85%;white-space:pre-wrap}" +
    ".ask-a{align-self:flex-start;background:#f5f6f8;padding:8px 11px;border-radius:10px;max-width:94%;white-space:pre-wrap;line-height:1.45}" +
    ".ask-meta{font-size:11px;color:#6b7385;margin-top:6px}.ask-err{color:#b42318}" +
    "#ask-form{display:flex;gap:8px;padding:10px;border-top:1px solid #e6e8ee}#ask-input{flex:1;padding:9px;border:1px solid #c9ced8;border-radius:8px;font:14px system-ui;resize:none}" +
    "#ask-send,.ask-primary{border:0;border-radius:8px;background:#1f4fd1;color:#fff;padding:7px 14px;cursor:pointer}" +
    ".ask-row{display:flex;gap:8px;flex-wrap:wrap}.ask-row button{padding:7px 12px;border-radius:8px;border:1px solid #c9ced8;background:transparent;color:inherit;cursor:pointer}.ask-row .ask-primary{background:#1f4fd1;color:#fff;border-color:#1f4fd1}" +
    "#ask-rules-text{width:100%;box-sizing:border-box;min-height:260px;padding:9px;border:1px solid #c9ced8;border-radius:8px;font:13px/1.45 system-ui;background:transparent;color:inherit}" +
    ".ask-pre{white-space:pre-wrap;font-size:13px;line-height:1.5}.ask-user{display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid #eef0f4}" +
    ".ask-user span{flex:1}#ask-foot{font-size:11px;color:#6b7385;padding:0 12px 8px}" +
    "@media (prefers-color-scheme: dark){#ask-panel{background:#171b22;color:#e6e8ee}.ask-q{background:#22304f}.ask-a{background:#222832}#ask-head,#ask-form{border-color:#2d3440}#ask-input,#ask-head select,#ask-head button{background:#11151b;color:#e6e8ee;border-color:#3a4250}.ask-user{border-color:#2d3440}}";

  var panel, log, side, input, send, select;

  function say(kind, text, meta, isError) {
    var box = el(
      "div",
      { class: kind === "q" ? "ask-q" : "ask-a" + (isError ? " ask-err" : "") },
      text,
    );
    if (meta) box.appendChild(el("div", { class: "ask-meta" }, meta));
    log.appendChild(box);
    log.scrollTop = log.scrollHeight;
    return box;
  }
  function showChat() {
    panel.classList.remove("side");
    input.focus();
  }
  function showSide(title) {
    side.textContent = "";
    side.appendChild(el("b", {}, title));
    panel.classList.add("side");
  }

  function openRules(note) {
    call("/api/octa/ask/rules?mode=" + mode).then(function (r) {
      if (!r.ok) {
        showSide("Rules");
        side.appendChild(
          el("div", { class: "ask-err" }, "Couldn't load the rules."),
        );
        return;
      }
      var b = r.body;
      if (!b.editable) {
        showSide("Command Center rules");
        side.appendChild(
          el(
            "div",
            { class: "ask-meta" },
            "These are the dashboard's own rules. They can't be changed here.",
          ),
        );
        side.appendChild(el("div", { class: "ask-pre" }, b.rules));
        var back = el("div", { class: "ask-row" });
        var close = el("button", { type: "button" }, "Back to chat");
        close.addEventListener("click", showChat);
        back.appendChild(close);
        side.appendChild(back);
        return;
      }
      showSide("Your analyst rules");
      side.appendChild(
        el(
          "div",
          { class: "ask-meta" },
          note ||
            (b.rules
              ? "Ask follows only these rules. Edit them, or delete them all."
              : "You have no rules yet. Start from the suggested rules, edit them, or write your own."),
        ),
      );
      var text = el("textarea", { id: "ask-rules-text", maxlength: "8000" });
      text.value = b.rules || b.suggested;
      side.appendChild(text);
      var row = el("div", { class: "ask-row" });
      var save = el(
        "button",
        { type: "button", class: "ask-primary" },
        "Save rules",
      );
      var suggested = el("button", { type: "button" }, "Use suggested");
      var del = el("button", { type: "button" }, "Delete all rules");
      var back2 = el("button", { type: "button" }, "Back to chat");
      var status = el("div", { class: "ask-meta" });
      save.addEventListener("click", function () {
        var v = text.value.trim();
        if (!v) {
          status.textContent =
            "Rules can't be empty. Use Delete to remove them.";
          return;
        }
        call("/api/octa/ask/rules", "PUT", { rules: v }).then(function (s) {
          status.textContent = s.ok
            ? "Saved. Ask will follow these rules."
            : "Couldn't save.";
          if (s.ok) {
            history = [];
            say("a", "Rules saved. Ask your question.");
            showChat();
          }
        });
      });
      suggested.addEventListener("click", function () {
        text.value = b.suggested;
      });
      del.addEventListener("click", function () {
        if (
          !window.confirm(
            "Delete all your analyst rules? Ask will ask for new rules before answering.",
          )
        )
          return;
        call("/api/octa/ask/rules", "DELETE").then(function (s) {
          status.textContent = s.ok ? "Deleted." : "Couldn't delete.";
          if (s.ok) {
            text.value = b.suggested;
            history = [];
          }
        });
      });
      back2.addEventListener("click", showChat);
      [save, suggested, del, back2].forEach(function (x) {
        row.appendChild(x);
      });
      side.appendChild(row);
      side.appendChild(status);
    });
  }

  function openAccess() {
    showSide("Analyst access");
    side.appendChild(
      el(
        "div",
        { class: "ask-meta" },
        "Tick who may use Analyst mode (their own rules, full warehouse queries). Admins always can.",
      ),
    );
    call("/api/octa/ask/analysts").then(function (r) {
      if (!r.ok) {
        side.appendChild(
          el("div", { class: "ask-err" }, "Couldn't load users."),
        );
        return;
      }
      r.body.users.forEach(function (u) {
        var row = el("label", { class: "ask-user" });
        var box = el("input", { type: "checkbox" });
        box.checked = u.analyst;
        box.disabled = u.fixed;
        row.appendChild(box);
        row.appendChild(
          el("span", {}, u.displayName + " (" + u.userId + ", " + u.role + ")"),
        );
        box.addEventListener("change", function () {
          box.disabled = true;
          call(
            "/api/octa/ask/analysts/" + encodeURIComponent(u.userId),
            "PUT",
            { analyst: box.checked },
          ).then(function (s) {
            box.disabled = false;
            if (!s.ok) box.checked = !box.checked;
          });
        });
        side.appendChild(row);
      });
      var back = el("button", { type: "button" }, "Back to chat");
      back.addEventListener("click", showChat);
      var wrap = el("div", { class: "ask-row" });
      wrap.appendChild(back);
      side.appendChild(wrap);
    });
  }

  function setMode(next) {
    mode = next;
    history = [];
    if (mode === "analyst") {
      call("/api/octa/ask/rules?mode=analyst").then(function (r) {
        if (r.ok && !r.body.rules)
          openRules("Before Analyst mode answers anything, set your rules.");
        else
          say(
            "a",
            "Analyst mode: answers follow your own rules. Click Rules to see or change them.",
          );
      });
    } else
      say(
        "a",
        "Command Center rules: the same numbers as the dashboard. Click Rules to see them.",
      );
  }

  function start() {
    document.head.appendChild(el("style", {}, css));
    var btn = el(
      "button",
      { id: "ask-btn", type: "button", "aria-expanded": "false" },
      "Ask",
    );
    panel = el("section", {
      id: "ask-panel",
      "aria-label": "Ask Command Center",
    });
    var head = el("div", { id: "ask-head" });
    head.appendChild(el("b", {}, "Ask"));
    select = el("select", { "aria-label": "Mode" });
    info.modes.forEach(function (m) {
      select.appendChild(
        el(
          "option",
          { value: m },
          m === "analyst" ? "Analyst" : "Command Center",
        ),
      );
    });
    if (info.modes.length < 2) select.disabled = true;
    select.addEventListener("change", function () {
      setMode(select.value);
    });
    var rulesBtn = el("button", { type: "button" }, "Rules");
    rulesBtn.addEventListener("click", function () {
      openRules();
    });
    head.appendChild(select);
    head.appendChild(rulesBtn);
    if (info.canManageAnalysts) {
      var accessBtn = el("button", { type: "button" }, "Analyst access");
      accessBtn.addEventListener("click", openAccess);
      head.appendChild(accessBtn);
    }
    log = el("div", { id: "ask-log", "aria-live": "polite" });
    side = el("div", { id: "ask-side" });
    var form = el("form", { id: "ask-form" });
    input = el("textarea", {
      id: "ask-input",
      rows: "2",
      maxlength: "2000",
      placeholder: "e.g. How is Hitech's OP to IP this month vs last?",
    });
    send = el("button", { id: "ask-send", type: "submit" }, "Send");
    form.appendChild(input);
    form.appendChild(send);
    panel.appendChild(head);
    panel.appendChild(log);
    panel.appendChild(side);
    panel.appendChild(form);
    panel.appendChild(
      el(
        "div",
        { id: "ask-foot" },
        "Your units only. Patient name, phone, age and address are never shown.",
      ),
    );
    document.body.appendChild(panel);
    document.body.appendChild(btn);

    btn.addEventListener("click", function () {
      var open = panel.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(open));
      if (open && !panel.classList.contains("side")) input.focus();
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q || busy) return;
      busy = true;
      send.disabled = true;
      input.value = "";
      say("q", q);
      var wait = say("a", "Working it out…");
      call("/api/octa/ask", "POST", {
        question: q,
        mode: mode,
        history: history,
      })
        .then(function (r) {
          wait.remove();
          if (!r.ok) {
            var msg =
              r.status === 401
                ? "Your session has ended. Sign in again."
                : r.status === 429
                  ? "Too many questions in a short time. Try again in a few minutes."
                  : r.status === 503
                    ? "Ask is not connected to Claude yet."
                    : r.status === 403
                      ? "Analyst mode isn't switched on for your account."
                      : "Couldn't answer that right now.";
            say("a", msg, null, true);
            return;
          }
          if (r.body.needsRules) {
            say("a", r.body.answer);
            openRules("Before Analyst mode answers anything, set your rules.");
            return;
          }
          var tools = (r.body.steps || []).map(function (s) {
            return s.tool;
          });
          say(
            "a",
            r.body.answer,
            r.body.rules + (tools.length ? " · " + tools.join(", ") : ""),
          );
          history.push(
            { role: "user", text: q },
            { role: "assistant", text: r.body.answer },
          );
          history = history.slice(-6);
        })
        .catch(function () {
          wait.remove();
          say("a", "Couldn't reach Command Center.", null, true);
        })
        .then(function () {
          busy = false;
          send.disabled = false;
        });
    });
  }

  function init() {
    call("/api/octa/ask")
      .then(function (r) {
        // Off (setting ask.in_app) or no model: no button at all.
        if (r.ok && r.body && r.body.available) {
          info = r.body;
          start();
        }
      })
      .catch(function () {});
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
