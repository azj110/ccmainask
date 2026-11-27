/* Ask Command Center: a chat drawer. Talks only to /api/octa/ask with the signed-in session. */
(function () {
  "use strict";
  var base = "/uat";
  var history = [];
  var mode = "command-center";
  var busy = false;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      node.setAttribute(k, attrs[k]);
    });
    if (text !== undefined) node.textContent = text;
    return node;
  }

  var css =
    "#ask-btn{position:fixed;right:20px;bottom:20px;z-index:60;border:0;border-radius:24px;padding:11px 18px;background:#1f4fd1;color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.18);cursor:pointer}" +
    "#ask-panel{position:fixed;right:20px;bottom:76px;z-index:61;width:min(420px,calc(100vw - 32px));height:min(600px,calc(100vh - 110px));background:#fff;color:#1c2330;border-radius:14px;box-shadow:0 10px 32px rgba(0,0,0,.22);display:none;flex-direction:column;font:14px system-ui,sans-serif;overflow:hidden}" +
    "#ask-panel.open{display:flex}#ask-head{padding:12px 14px;border-bottom:1px solid #e6e8ee;display:flex;align-items:center;gap:8px}" +
    "#ask-head b{flex:1}#ask-mode{font:13px system-ui;padding:4px 6px;border:1px solid #c9ced8;border-radius:6px}" +
    "#ask-log{flex:1;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}" +
    ".ask-q{align-self:flex-end;background:#eef2fd;padding:8px 11px;border-radius:10px;max-width:85%;white-space:pre-wrap}" +
    ".ask-a{align-self:flex-start;background:#f5f6f8;padding:8px 11px;border-radius:10px;max-width:92%;white-space:pre-wrap;line-height:1.45}" +
    ".ask-meta{font-size:11px;color:#6b7385;margin-top:6px}.ask-err{color:#b42318}" +
    "#ask-form{display:flex;gap:8px;padding:10px;border-top:1px solid #e6e8ee}#ask-input{flex:1;padding:9px;border:1px solid #c9ced8;border-radius:8px;font:14px system-ui;resize:none}" +
    "#ask-send{border:0;border-radius:8px;background:#1f4fd1;color:#fff;padding:0 14px;cursor:pointer}#ask-foot{font-size:11px;color:#6b7385;padding:0 12px 8px}" +
    "@media (prefers-color-scheme: dark){#ask-panel{background:#171b22;color:#e6e8ee}.ask-q{background:#22304f}.ask-a{background:#222832}#ask-head,#ask-form{border-color:#2d3440}#ask-input,#ask-mode{background:#11151b;color:#e6e8ee;border-color:#3a4250}}";

  function start(info) {
    document.head.appendChild(el("style", {}, css));
    var btn = el(
      "button",
      { id: "ask-btn", type: "button", "aria-expanded": "false" },
      "Ask",
    );
    var panel = el("section", {
      id: "ask-panel",
      "aria-label": "Ask Command Center",
    });
    var head = el("div", { id: "ask-head" });
    head.appendChild(el("b", {}, "Ask Command Center"));
    var select = el("select", { id: "ask-mode", "aria-label": "Rules" });
    info.modes.forEach(function (m) {
      select.appendChild(
        el(
          "option",
          { value: m },
          m === "analysis" ? "Analysis rules" : "Command Center rules",
        ),
      );
    });
    if (info.modes.length < 2) select.disabled = true;
    select.addEventListener("change", function () {
      mode = select.value;
      history = [];
      say(
        "a",
        mode === "analysis"
          ? "Analysis rules: HIS-checked 90-day conversion, in-hospital advice shown separately, no exclusions."
          : "Command Center rules: the same numbers as the dashboard.",
      );
    });
    head.appendChild(select);
    var log = el("div", { id: "ask-log", "aria-live": "polite" });
    var form = el("form", { id: "ask-form" });
    var input = el("textarea", {
      id: "ask-input",
      rows: "2",
      maxlength: "1000",
      placeholder: "e.g. How is Hitech's OP to IP this month vs last?",
    });
    var send = el("button", { id: "ask-send", type: "submit" }, "Send");
    form.appendChild(input);
    form.appendChild(send);
    panel.appendChild(head);
    panel.appendChild(log);
    panel.appendChild(form);
    panel.appendChild(
      el(
        "div",
        { id: "ask-foot" },
        "Figures for your units only. No patient details are shared.",
      ),
    );
    document.body.appendChild(panel);
    document.body.appendChild(btn);

    function say(kind, text, meta, isError) {
      var box = el(
        "div",
        {
          class: kind === "q" ? "ask-q" : "ask-a" + (isError ? " ask-err" : ""),
        },
        text,
      );
      if (meta) box.appendChild(el("div", { class: "ask-meta" }, meta));
      log.appendChild(box);
      log.scrollTop = log.scrollHeight;
      return box;
    }
    btn.addEventListener("click", function () {
      var open = panel.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(open));
      if (open) input.focus();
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
      fetch(base + "/api/octa/ask", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-aster-csrf": "governed-mutation",
        },
        body: JSON.stringify({ question: q, mode: mode, history: history }),
      })
        .then(function (r) {
          return r.json().then(function (b) {
            return { ok: r.ok, status: r.status, body: b };
          });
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
                    ? "Ask is not switched on yet for this site."
                    : "Couldn't answer that right now.";
            say("a", msg, null, true);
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
    fetch(base + "/api/octa/ask", { credentials: "include" })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (info) {
        if (info && info.available) start(info);
      })
      .catch(function () {});
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
