/* global window */
/*
 * My preferences (lane am-workspace): how this person is told about actions. Channel and quiet
 * hours are read-only for now (Prodigy sets them during onboarding), and the page says so.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;

  async function render(ctx) {
    const p = await api.preferences();
    if (!ctx.live()) return;
    const name = "ws-channel";
    const channels = [
      [
        "whatsapp",
        "WhatsApp",
        "New actions, reminders and claims to confirm, with Accept and Decline buttons.",
      ],
      ["email", "Email", "The same notices by email, plus the daily digest."],
      ["both", "Both", "WhatsApp first; email carries the same links."],
    ];
    ctx.paint(
      ui.banner({
        tone: "neutral",
        title: "Read-only for now.",
        text: p.reason,
      }),
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-pref-ch" } },
        h("h2", { class: "ws-card-h", id: "ws-pref-ch" }, "Where you are told"),
        h(
          "fieldset",
          { class: "ws-fieldset", disabled: true },
          h("legend", { class: "ws-label" }, "Channel"),
          channels.map(([v, label, help]) =>
            h(
              "label",
              { class: "ws-radio" },
              h("input", {
                type: "radio",
                name,
                value: v,
                checked: p.channel === v ? true : null,
              }),
              h("span", null, h("b", null, label + ". "), help),
            ),
          ),
        ),
        h(
          "p",
          { class: "ws-hint" },
          "Every notice also shows on My day. Messages carry totals and action text only, never patient details.",
        ),
      ),
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-pref-q" } },
        h("h2", { class: "ws-card-h", id: "ws-pref-q" }, "Quiet hours"),
        h(
          "dl",
          { class: "ws-dl" },
          h("dt", null, "No WhatsApp messages between"),
          h(
            "dd",
            null,
            p.quietHours
              ? p.quietHours.from + " and " + p.quietHours.to + " (IST)"
              : ui.unknown("not set"),
          ),
          h("dt", null, "Daily digest"),
          h(
            "dd",
            null,
            p.digestAt
              ? "Email at " +
                  p.digestAt +
                  " (IST), after the morning data refresh"
              : ui.unknown("not scheduled"),
          ),
        ),
      ),
      h(
        "section",
        { class: "ws-card", aria: { labelledby: "ws-pref-k" } },
        h("h2", { class: "ws-card-h", id: "ws-pref-k" }, "Keyboard shortcuts"),
        h(
          "dl",
          { class: "ws-keys" },
          ui.SHORTCUTS.map(([k, d]) => [
            h("dt", null, h("kbd", null, k)),
            h("dd", null, d),
          ]),
        ),
      ),
    );
  }

  ws.register("prefs", { title: "My preferences", render });
})();
