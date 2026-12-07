/* global window, document, location, history, URLSearchParams, clearInterval, setInterval, setTimeout */
/*
 * Action workspace — shell, router, keyboard, undo and poll (lane am-workspace).
 *
 * runtime.js loads the ws-*.js files and calls OCTA_WS.mount() once the app is up. The workspace
 * is one extra <section class="view" id="view-ws"> inside Command Center's own shell: same login,
 * masthead and look. Pages register with OCTA_WS.register(name, page) from their own files.
 *
 * Routes (hash, so a link works without a server change): #ws/day, #ws/board, #ws/action/<id>,
 * #ws/raise?parent=<id>, #ws/review, #ws/settings, #ws/prefs, #ws/gallery.
 * A path link /…/actions/<id> (contracts.ts Notice.link) is rewritten to #ws/action/<id> on load.
 */
(function () {
  "use strict";
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ui || !api) return;
  const { h, clear } = ui;

  const pages = {};
  let mounted = false;
  let section = null;
  let host = null;
  let subnav = null;
  let me = null;
  let units = {};
  let current = null;
  let previousView = null;
  let renderSeq = 0;
  let pollTimer = null;
  let cursor = 0;
  const pending = [];
  let gPrefix = false;

  const NAV = [
    ["day", "My day"],
    ["board", "Action board"],
    ["review", "Review pack"],
    // --- am-journey-ui --- shown only to the roles the journeys page allows
    ["journeys", "Journeys"],
    // --- end am-journey-ui ---
    // --- am-admin-gaps --- CRM change requests and the detection rules (leaders; Rules also process admins)
    ["changes", "Changes"],
    ["rules", "Rules"],
    // --- end am-admin-gaps ---
    // --- am-journey-gaps --- the patient templates journeys send
    ["journey-templates", "Patient templates"],
    // --- end am-journey-gaps ---
    // --- am-worklist-ui --- the SLM's own list, and the unit's lists for the Unit Head and above
    ["worklist", "My worklist"],
    ["worklist-unit", "Unit worklist"],
    // --- end am-worklist-ui ---
    ["settings", "Settings"],
    ["prefs", "My preferences"],
    ["gallery", "Components"],
  ];

  function register(name, page) {
    pages[name] = page;
  }
  const allowedPage = (name, query) => {
    const p = pages[name];
    if (!p || !me) return false;
    return !p.allow || p.allow(me, query); // am-actions-ux: the query lets "raise?parent=" open to owners
  };

  // ---- shell ---------------------------------------------------------------------------------------
  function buildSubnav() {
    clear(subnav);
    const list = h("ul", { class: "ws-subnav-list" });
    for (const [name, label] of NAV) {
      if (!allowedPage(name)) continue;
      list.append(
        h(
          "li",
          null,
          h(
            "a",
            {
              href: "#ws/" + name,
              class: "ws-subnav-link",
              data: { page: name },
              aria: { current: current?.name === name ? "page" : null },
            },
            label,
          ),
        ),
      );
    }
    subnav.append(
      list,
      h(
        "div",
        { class: "ws-subnav-tools" },
        allowedPage("raise")
          ? h(
              "a",
              { href: "#ws/raise", class: "ws-btn ws-btn-primary ws-btn-sm" },
              "Raise action",
            )
          : null,
        h(
          "button",
          {
            type: "button",
            class: "ws-btn ws-btn-sm ws-palette-btn",
            aria: { keyshortcuts: "Control+K", label: "Go to (Ctrl+K)" },
            onclick: () => openPalette(),
          },
          ui.icon("search"),
          h("span", { class: "ws-hide-sm" }, "Go to "),
          h("kbd", { class: "ws-hide-sm" }, "Ctrl K"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "ws-btn ws-btn-sm ws-hide-sm",
            aria: { label: "Keyboard shortcuts" },
            onclick: () => ui.shortcutsHelp(),
          },
          "?",
        ),
      ),
    );
  }
  function markNav() {
    for (const a of subnav.querySelectorAll(".ws-subnav-link"))
      if (a.dataset.page === current?.name)
        a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
  }
  function ensureSection() {
    if (section) return;
    const main = document.querySelector("main.main") || document.body;
    subnav = h("nav", {
      class: "ws-subnav",
      aria: { label: "Actions workspace" },
    });
    host = h("div", { class: "ws-host", id: "ws-host" });
    section = h(
      "section",
      {
        class: "view ws-view",
        id: "view-ws",
        aria: { label: "Actions workspace" },
      },
      subnav,
      host,
    );
    main.append(section);
  }
  function addEntry() {
    const tabs = document.querySelector("nav.tabs");
    const entry = h(
      "button",
      {
        type: "button",
        class: "nav-btn ws-nav-btn",
        data: { view: "ws" },
        onclick: () => go("day"),
      },
      "Actions",
    );
    // Leadership has no tab row (tabRow false): the entry goes in the user menu instead.
    if (tabs && !tabs.hidden) tabs.append(entry);
    else {
      const menu = document.querySelector(".octa-menu");
      const items = menu?.querySelectorAll("button");
      const before = items?.[items.length - 1] || null;
      const b = h(
        "button",
        { type: "button", class: "mx-action", onclick: () => go("day") },
        "Actions",
      );
      if (menu) menu.insertBefore(b, before);
    }
    // Any other tab leaves the workspace; Command Center's own go() then draws its page.
    tabs?.addEventListener(
      "click",
      (e) => {
        const btn = e.target.closest?.(".nav-btn");
        if (btn && !btn.classList.contains("ws-nav-btn")) leave(false);
      },
      true,
    );
  }
  function activate() {
    if (document.body.classList.contains("ws-on")) return;
    previousView = window.OCTA_RENDER?.currentView?.() || "command";
    document.body.classList.add("ws-on");
    for (const v of document.querySelectorAll("main .view"))
      v.classList.toggle("on", v === section);
    for (const b of document.querySelectorAll(".nav-btn"))
      b.classList.toggle("active", b.classList.contains("ws-nav-btn"));
    startPoll();
  }
  /** Leave the workspace. restore: draw the Command Center page that was open before. */
  function leave(restore) {
    if (!document.body.classList.contains("ws-on")) return;
    flushPending();
    document.body.classList.remove("ws-on");
    section.classList.remove("on");
    stopPoll();
    current = null;
    if (location.hash.startsWith("#ws"))
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
    if (restore) window.navTo?.(previousView || "command");
  }
  function setHeading(title, crumb) {
    const t = document.getElementById("page-title");
    if (t) t.textContent = title;
    const c = document.getElementById("crumb");
    if (c) {
      c.textContent = crumb || "Actions";
      c.style.display = "";
    }
    const w = document.getElementById("window-label");
    if (w) w.textContent = "Today · " + ui.fmtDay(api.today());
    document.title = title + " · Actions · CarePro Command Center";
  }

  // ---- routing ------------------------------------------------------------------------------------
  function parse(hash) {
    const raw = String(hash || "").replace(/^#/, "");
    if (!raw.startsWith("ws")) return null;
    const [path, query] = raw.split("?");
    const parts = path.split("/").filter(Boolean).slice(1);
    return {
      name: parts[0] || "day",
      id: parts[1] ? decodeURIComponent(parts[1]) : null,
      query: new URLSearchParams(query || ""),
    };
  }
  function go(name, id, query) {
    const hash =
      "#ws/" +
      name +
      (id ? "/" + encodeURIComponent(id) : "") +
      (query ? "?" + query : "");
    if (location.hash === hash) route();
    else location.hash = hash;
  }
  async function route() {
    const r = parse(location.hash);
    if (!r) {
      leave(true);
      return;
    }
    ensureSection();
    activate();
    if (!pages[r.name]) r.name = "day";
    if (!allowedPage(r.name, r.query)) {
      current = { name: r.name };
      setHeading("Not available", "Actions");
      clear(host).append(
        ui.emptyState({
          title: "This page is not available for your role.",
          detail: "Ask Prodigy support if you think you should see it.",
          action: ui.link("Go to My day", "#ws/day", "ws-btn"),
        }),
      );
      markNav();
      return;
    }
    const page = pages[r.name];
    current = { name: r.name, id: r.id, query: r.query, page };
    markNav();
    setHeading(
      typeof page.title === "function" ? page.title(r) : page.title,
      page.crumb || "Actions",
    );
    const mine = ++renderSeq;
    clear(host).append(ui.loading());
    const ctx = context(r, mine);
    try {
      await page.render(ctx);
    } catch (e) {
      if (ctx.live())
        clear(host).append(ui.errorState(e?.message, () => route()));
    }
    if (ctx.live()) {
      const h1 = document.getElementById("page-title");
      if (r.focus !== false && h1 && document.activeElement === document.body) {
        h1.setAttribute("tabindex", "-1");
        h1.focus({ preventScroll: true });
      }
    }
  }
  /** What a page gets. `live()` turns false once the user has moved on, so late answers are dropped. */
  function context(r, mine) {
    const live = () => mine === renderSeq;
    return {
      api,
      ui,
      me,
      units,
      id: r.id,
      query: r.query,
      today: api.today(),
      live,
      /** Replace the page body (ignored once the user has moved on). */
      paint(...nodes) {
        if (!live()) return;
        clear(host).append(...nodes.flat().filter(Boolean));
      },
      host: () => host,
      go,
      setTitle: (title) => live() && setHeading(title, "Actions"),
      openView,
      act,
      refresh: () => route(),
    };
  }
  /** A number links to the Command Center page it comes from. */
  function openView(view) {
    leave(false);
    if (window.OCTA?.permitted?.(view) === false) {
      ui.toast("That Command Center page is not open to your role.");
      go("day");
      return;
    }
    window.navTo?.(view);
  }

  // ---- writes: optimistic, versioned, 10 s undo -------------------------------------------------------
  /**
   * Run a write the way every workspace button does:
   *   optimistic() draws the new state at once; the write is sent after `undoSeconds` (10) unless
   *   Undo is pressed, which calls revert(). send() → WriteResult. A conflict or refusal reverts
   *   and says why. Writes with undoSeconds 0 go at once (e.g. a confirmed preview).
   */
  function act({ text, optimistic, revert, send, done, undoSeconds = 10 }) {
    optimistic?.();
    const job = { sent: false };
    const commit = async () => {
      job.sent = true;
      const i = pending.indexOf(job);
      if (i >= 0) pending.splice(i, 1);
      let r;
      try {
        r = await send();
      } catch (e) {
        r = {
          ok: false,
          reason: "error",
          message: e?.message || "Network error",
        };
      }
      if (!r?.ok) {
        revert?.();
        ui.toast(
          r?.reason === "conflict"
            ? r.message + " Reload to see it."
            : "Not saved: " + (r?.message || "try again."),
          "red",
        );
      }
      done?.(r);
      return r;
    };
    if (!undoSeconds) return commit();
    job.handle = ui.undoToast({
      text,
      seconds: undoSeconds,
      onUndo: () => {
        const i = pending.indexOf(job);
        if (i >= 0) pending.splice(i, 1);
        revert?.();
      },
      onCommit: commit,
    });
    pending.push(job);
    return job;
  }
  function flushPending() {
    for (const job of pending.slice()) job.handle?.flush();
  }
  function undoLast() {
    const job = pending[pending.length - 1];
    if (job) job.handle.cancel();
    return !!job;
  }

  // ---- poll -----------------------------------------------------------------------------------------
  async function pollNow() {
    if (!document.body.classList.contains("ws-on")) return [];
    let r;
    try {
      r = await api.changes(cursor);
    } catch {
      return [];
    }
    const first = cursor === 0;
    cursor = r.cursor;
    if (first || !r.changed.length) return [];
    const page = current?.page;
    if (page?.onChanges) page.onChanges(r.changed, current);
    return r.changed;
  }
  function startPoll() {
    stopPoll();
    void pollNow();
    pollTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") void pollNow();
    }, 30_000);
  }
  function stopPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  // ---- palette and keys --------------------------------------------------------------------------------
  async function openPalette() {
    const items = NAV.filter(([n]) => allowedPage(n)).map(([n, label]) => ({
      group: "Page",
      label,
      run: () => go(n),
    }));
    if (allowedPage("raise"))
      items.unshift({
        group: "Do",
        label: "Raise an action",
        run: () => go("raise"),
      });
    items.push({
      group: "Do",
      label: "Keyboard shortcuts",
      run: () => ui.shortcutsHelp(),
    });
    items.push({
      group: "Page",
      label: "Back to Command Center",
      run: () => leave(true),
    });
    const dlg = ui.palette(items);
    try {
      const list = await api.listActions({});
      if (!dlg.el.isConnected) return;
      for (const a of list.actions)
        items.push({
          group: a.actionId,
          label: a.title,
          hint: ui.STATUS[a.status]?.[0],
          run: () => go("action", a.actionId),
        });
      dlg.el.querySelector("input")?.dispatchEvent(new window.Event("input"));
    } catch {
      /* pages only */
    }
  }
  const typing = (el) =>
    el &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  function rows() {
    return [...host.querySelectorAll("[data-ws-row]")].filter(
      (r) => r.offsetParent !== null,
    );
  }
  function currentRow() {
    return document.activeElement?.closest?.("[data-ws-row]") || null;
  }
  function moveRow(step) {
    const list = rows();
    if (!list.length) return;
    const i = list.indexOf(currentRow());
    const next =
      list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + step))];
    next.focus();
    next.scrollIntoView?.({ block: "nearest" });
  }
  function rowButton(row, op) {
    return row?.querySelector('[data-ws-op="' + op + '"]:not([disabled])');
  }
  function onKey(e) {
    if (!document.body.classList.contains("ws-on")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (!document.querySelector("dialog[open]")) void openPalette();
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === "z" &&
      !typing(e.target)
    ) {
      if (undoLast()) e.preventDefault();
      return;
    }
    if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (gPrefix) {
      gPrefix = false;
      const dest = { d: "day", b: "board", r: "review", s: "settings" }[e.key];
      if (dest && allowedPage(dest)) {
        e.preventDefault();
        go(dest);
      }
      return;
    }
    const row = currentRow();
    switch (e.key) {
      case "g":
        gPrefix = true;
        setTimeout(() => (gPrefix = false), 1200);
        return;
      case "/": {
        e.preventDefault();
        const search = host.querySelector("[data-ws-search]");
        if (search) search.focus();
        else void openPalette();
        return;
      }
      case "?":
        e.preventDefault();
        ui.shortcutsHelp();
        return;
      case "j":
        e.preventDefault();
        moveRow(1);
        return;
      case "k":
        e.preventDefault();
        moveRow(-1);
        return;
      case "Enter":
        if (row && e.target === row) {
          e.preventDefault();
          row.querySelector(".ws-row-link")?.click();
        }
        return;
      case "a":
      case "r": {
        const b = rowButton(row, e.key === "a" ? "accept" : "reject");
        if (b) {
          e.preventDefault();
          b.click();
        }
        return;
      }
      case "x": {
        const c = row?.querySelector(".ws-check");
        if (c) {
          e.preventDefault();
          c.click();
        }
        return;
      }
    }
  }

  // ---- mount ------------------------------------------------------------------------------------------
  /** Called once by runtime.js (block "am-workspace") after the app has drawn its first page. */
  async function mount() {
    if (mounted) return;
    mounted = true;
    // The viewer is the signed-in person (lane am-ledger-tools: the server resolves them).
    me = await api.me();
    for (const u of await api.units()) units[u.key] = u.label;
    // Doctors have no actions in this phase.
    if (window.OCTA_PROFILE?.role === "doctor") return;
    const path = location.pathname.match(/\/actions\/([A-Za-z0-9-]{1,40})\/?$/);
    if (path && !location.hash)
      history.replaceState(
        history.state,
        "",
        location.pathname.replace(/\/actions\/[^/]+\/?$/, "/") +
          location.search +
          "#ws/action/" +
          path[1],
      );
    // --- am-admin-gaps --- a setting-change notice links to /octa/settings/<key>: open the Settings page.
    const setting = location.pathname.match(
      /\/settings\/([a-z0-9_.]{1,80})\/?$/,
    );
    if (setting && !location.hash)
      history.replaceState(
        history.state,
        "",
        location.pathname.replace(/\/settings\/[^/]+\/?$/, "/") +
          location.search +
          "#ws/settings",
      );
    // --- end am-admin-gaps ---
    ensureSection();
    buildSubnav();
    addEntry();
    // Command Center's own Back handling (octa-app.js) steps out of the page on a popstate it
    // does not own. A move between workspace addresses is ours: tell it to leave those alone.
    const ownBack = window.OCTA_POPUP_BACK;
    window.OCTA_POPUP_BACK = (event) =>
      location.hash.startsWith("#ws") ||
      document.body.classList.contains("ws-on") ||
      !!ownBack?.(event);
    window.addEventListener("hashchange", () => void route());
    document.addEventListener("keydown", onKey);
    window.addEventListener("pagehide", flushPending);
    if (location.hash.startsWith("#ws")) await route();
  }

  window.OCTA_WS = {
    register,
    mount,
    go,
    leave,
    act,
    pollNow,
    undoLast,
    openPalette,
    pages,
    units: () => units,
    me: () => me,
  };
})();
