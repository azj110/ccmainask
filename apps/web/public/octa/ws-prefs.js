/* global window */
/*
 * My preferences (lane am-workspace; channel made editable by lane am-actions-ux, US-2.1): how this
 * person is told about actions. The channel is their own choice, saved on their Command Center
 * record with a version check. Quiet hours and the digest hour are the same for everyone (a process
 * admin sets them in Settings), so they show read-only with that reason. The page also says which
 * channels really send right now, so nobody waits for an email that is switched off.
 */
(function () {
  "use strict";
  const ws = window.OCTA_WS;
  const ui = window.OCTA_WS_UI;
  const api = window.OCTA_WS_API;
  if (!ws || !ui || !api) return;
  const { h } = ui;
  const WORDS = { whatsapp: "on WhatsApp", email: "by email" };

  async function render(ctx) {
    let p = await api.preferences();
    if (!ctx.live()) return;

    function paint() {
      const name = "ws-channel";
      const channels = [
        [
          "whatsapp",
          "WhatsApp",
          "New actions, reminders and claims to confirm, with Accept and Decline buttons.",
          p.whatsappOn,
        ],
        [
          "email",
          "Email",
          "The same notices by email, plus the daily digest.",
          p.emailOn,
        ],
        [
          "both",
          "Both",
          "WhatsApp first; email carries the same links.",
          p.whatsappOn || p.emailOn,
        ],
      ];
      const radios = channels.map(([v, label, help, live]) =>
        h(
          "label",
          { class: "ws-radio" },
          h("input", {
            type: "radio",
            name,
            value: v,
            checked: p.channel === v ? true : null,
            disabled: v !== "email" && !p.hasPhone && !p.readOnly ? true : null,
          }),
          h(
            "span",
            null,
            h("b", null, label + ". "),
            help,
            live
              ? null
              : h(
                  "span",
                  { class: "ws-sub" },
                  " Switched off on this site right now.",
                ),
          ),
        ),
      );
      const msg = h("p", { class: "ws-field-err", role: "alert" });
      const save = h("span", { class: "ws-save" });
      const saveBtn = p.readOnly
        ? null
        : ui.button(
            "Save channel",
            async () => {
              msg.textContent = "";
              const chosen = radios
                .map((l) => l.querySelector("input"))
                .find((i) => i.checked)?.value;
              if (!chosen || chosen === p.channel) {
                msg.textContent = "Pick a different channel first.";
                return;
              }
              ui.saveState(save, "saving");
              const r = await api.savePreferences(chosen, p.version);
              if (!ctx.live()) return;
              if (!r.ok) {
                save.replaceChildren();
                msg.textContent = r.message;
                return;
              }
              p = await api.preferences();
              if (!ctx.live()) return;
              paint();
              ui.toast(
                "Saved. Notices go " +
                  (chosen === "both"
                    ? "on WhatsApp and by email"
                    : WORDS[chosen]) +
                  " from the next one.",
                "green",
              );
            },
            { primary: true, data: { wsPrefs: "save" } },
          );
      const digest = (p.digest || []).map((c) => WORDS[c]).filter(Boolean);
      ctx.paint(
        ui.banner({
          tone: "neutral",
          title: p.readOnly ? "Read-only for now." : null,
          text: p.reason,
        }),
        h(
          "section",
          { class: "ws-card", aria: { labelledby: "ws-pref-ch" } },
          h(
            "div",
            { class: "ws-card-row" },
            h(
              "h2",
              { class: "ws-card-h", id: "ws-pref-ch" },
              "Where you are told",
            ),
            save,
          ),
          h(
            "fieldset",
            { class: "ws-fieldset", disabled: p.readOnly ? true : null },
            h("legend", { class: "ws-label" }, "Channel"),
            radios,
          ),
          !p.hasPhone && !p.readOnly
            ? h(
                "p",
                { class: "ws-hint" },
                "WhatsApp needs your mobile number on your account. Ask an admin to add it.",
              )
            : null,
          saveBtn ? h("div", { class: "ws-form-foot" }, msg, saveBtn) : null,
          h(
            "p",
            { class: "ws-hint" },
            "Every notice also shows on My day. Messages carry totals and action text only, never personal details of the people we treat.",
          ),
        ),
        h(
          "section",
          { class: "ws-card", aria: { labelledby: "ws-pref-q" } },
          h(
            "h2",
            { class: "ws-card-h", id: "ws-pref-q" },
            "Quiet hours and digest",
          ),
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
              { data: { wsDigest: "1" } },
              digest.length
                ? "At " +
                    p.digestAt +
                    " (IST) " +
                    digest.join(" and ") +
                    ", after the morning data refresh"
                : "None: no channel sends the digest on this site right now.",
            ),
          ),
          h(
            "p",
            { class: "ws-hint" },
            "These are the same for everyone. A process admin changes them in Settings.",
          ),
        ),
        h(
          "section",
          { class: "ws-card", aria: { labelledby: "ws-pref-k" } },
          h(
            "h2",
            { class: "ws-card-h", id: "ws-pref-k" },
            "Keyboard shortcuts",
          ),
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
    paint();
  }

  ws.register("prefs", { title: "My preferences", render });
})();
