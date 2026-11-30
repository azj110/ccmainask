/*
 * Settings → WhatsApp (docs/whatsapp/PRD.md W0.1, W0.2). Loaded by runtime.js after octa-app.js.
 * Admins only: the section renders nothing unless window.OCTA.canAccessSettings() is true, and the
 * server refuses everyone else anyway. Each tab is filled by its lane's file through registerWaTab.
 */
(function () {
  "use strict";
  const TABS = [
    ["connection", "Connection"],
    ["templates", "Templates"],
    ["recipients", "Recipients"],
    ["log", "Delivery log"],
    ["triggers", "Triggers"],
  ];
  const renderers = {};
  let active = "connection";
  let drawing = 0;
  let sending = null;

  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const byId = (id) => document.getElementById(id);
  const admin = () => !!window.OCTA?.canAccessSettings?.();

  /** The section's HTML inside renderSettings(); empty for anyone but an admin. */
  function settingsSection() {
    if (!admin()) return "";
    return (
      '<div class="sec-title"><h2>WhatsApp</h2><div class="rule"></div>' +
      '<span class="note">messages to staff on WhatsApp · totals and rates only, never patient details · off until an admin turns sending on</span></div>' +
      '<div class="wa-admin" id="wa-admin">' +
      '<div class="wa-switch" id="wa-switch"><span id="wa-switch-state" role="status">Sending: checking…</span> ' +
      '<button type="button" class="btn" id="wa-switch-btn" disabled onclick="OCTA_WA.toggleSwitch()">Turn on</button> ' +
      '<span id="wa-switch-msg" class="note" role="alert"></span></div>' +
      '<div class="wa-tabs" role="tablist" aria-label="WhatsApp">' +
      TABS.map(
        ([key, label]) =>
          '<button type="button" role="tab" class="wa-tab" id="wa-tab-' +
          key +
          '" aria-selected="' +
          (key === active) +
          '" onclick="OCTA_WA.show(\'' +
          key +
          "')\">" +
          esc(label) +
          "</button>",
      ).join("") +
      '</div><div class="wa-panel" id="wa-panel" role="tabpanel"></div></div>'
    );
  }

  function draw() {
    const panel = byId("wa-panel");
    if (!panel || !admin()) return;
    for (const [key] of TABS) {
      const tab = byId("wa-tab-" + key);
      if (tab?.setAttribute) tab.setAttribute("aria-selected", key === active);
    }
    const render = renderers[active];
    const mine = ++drawing;
    if (render) {
      // A tab whose answer arrives after the user moved on must not write over the tab now
      // showing: the panel a renderer gets goes quiet once another drawing has started.
      const live = () => drawing === mine;
      const host = new Proxy(panel, {
        get(target, key) {
          const value = Reflect.get(target, key);
          return typeof value === "function"
            ? (...args) => (live() ? value.apply(target, args) : undefined)
            : value;
        },
        set(target, key, value) {
          if (live()) Reflect.set(target, key, value);
          return true;
        },
      });
      try {
        render(host, window.OCTA);
      } catch {
        panel.innerHTML =
          '<p class="note">This tab could not be shown. Reload the page.</p>';
      }
    } else
      panel.innerHTML =
        '<p class="note">Not built yet: this tab arrives in a later release.</p>';
  }

  function showSwitch() {
    const state = byId("wa-switch-state");
    const button = byId("wa-switch-btn");
    if (!state || !button) return;
    if (!sending) {
      state.textContent = "Sending: could not be read";
      button.disabled = true;
      return;
    }
    state.textContent = sending.value.enabled ? "Sending: on" : "Sending: off";
    button.textContent = sending.value.enabled ? "Turn off" : "Turn on";
    button.disabled = false;
  }
  async function loadSwitch() {
    try {
      sending = await window.OCTA.request("/api/octa/whatsapp/switch");
    } catch {
      sending = null;
    }
    showSwitch();
  }
  async function toggleSwitch() {
    if (!sending) return;
    const msg = byId("wa-switch-msg");
    const button = byId("wa-switch-btn");
    if (button) button.disabled = true;
    if (msg) msg.textContent = "";
    try {
      sending = await window.OCTA.request("/api/octa/whatsapp/switch", {
        method: "PUT",
        body: JSON.stringify({
          value: { enabled: !sending.value.enabled },
          expectedVersion: sending.version,
        }),
      });
    } catch (e) {
      if (msg) msg.textContent = e?.message || "Could not save.";
    }
    showSwitch();
  }

  /** Called by renderSettings() once the page is on screen. */
  function afterRender() {
    if (!admin() || !byId("wa-panel")) return;
    draw();
    void loadSwitch();
  }

  window.OCTA_WA = {
    TABS,
    settingsSection,
    afterRender,
    show(key) {
      if (!TABS.some(([k]) => k === key)) return;
      active = key;
      draw();
    },
    /** A lane's file calls this with its tab key and a function that fills the panel. */
    registerWaTab(key, render) {
      if (!TABS.some(([k]) => k === key) || typeof render !== "function")
        return;
      renderers[key] = render;
      if (key === active) draw();
    },
    toggleSwitch,
    esc,
  };
})();
