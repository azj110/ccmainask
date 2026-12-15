import type { SettingDefinition } from "../action/contracts.js";
import { deps } from "../octa/platform/store.js";

/**
 * Whether the Ask chat inside the Command Center website is on (owner decision 2026-12-07: off; people
 * use Claude through the MCP connector instead). The versioned setting `ask.in_app`, read on every call so
 * an admin's change applies at once. Off hides the Ask button and refuses questions; the MCP connector
 * (talk/connector-*) is not affected. A setting that cannot be read counts as off.
 * Tests may replace `inAppAsk.enabled`; they restore what they change.
 */
export const IN_APP_ASK_KEY = "ask.in_app";

export const ASK_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: IN_APP_ASK_KEY,
    level: "group",
    description:
      "Whether the Ask chat appears inside the Command Center website (on) or not (off). Claude through the MCP connector is not affected.",
    allowed: { kind: "enum", values: ["on", "off"] },
    bestPractice: "off",
  },
];

async function readEnabled(): Promise<boolean> {
  try {
    const [{ SettingsService }, { checkScope }] = await Promise.all([
      import("../action/settings/service.js"),
      import("../action/scope.js"),
    ]);
    const settings = new SettingsService({
      db: deps.db,
      table: deps.tables.config,
      scopeCheck: checkScope,
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
    });
    const r = await settings.get(IN_APP_ASK_KEY, null);
    return (r?.value ?? "off") === "on";
  } catch {
    console.warn(
      JSON.stringify({
        event: "octa_ask",
        reason: "in_app_setting_unreadable",
      }),
    );
    return false;
  }
}

export const inAppAsk: { enabled: () => Promise<boolean> } = {
  enabled: readEnabled,
};
