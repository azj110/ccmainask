import { deps } from "../platform/store.js";

/**
 * Whether a recorded opt-in is needed before WhatsApp reaches a staff member (owner decision 2026-12-07:
 * no opt-in blocker by default). It is the versioned setting `whatsapp.require_opt_in` (default "off"),
 * read from the settings store on every check, so an admin's change takes effect at once. Opting out is a
 * separate rule and always wins (consent.ts). A setting that cannot be read counts as "on": unsure means
 * the stricter rule. Tests may replace `requireOptIn`; they restore what they change.
 */
export const REQUIRE_OPT_IN_KEY = "whatsapp.require_opt_in";

async function readRequireOptIn(): Promise<boolean> {
  try {
    const [{ SettingsService }, { checkScope }] = await Promise.all([
      import("../../action/settings/service.js"),
      import("../../action/scope.js"),
    ]);
    const settings = new SettingsService({
      db: deps.db,
      table: deps.tables.config,
      scopeCheck: checkScope,
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
    });
    const r = await settings.get(REQUIRE_OPT_IN_KEY, null);
    return (r?.value ?? "off") === "on";
  } catch {
    console.warn(
      JSON.stringify({
        event: "octa_whatsapp_consent",
        reason: "opt_in_setting_unreadable",
      }),
    );
    return true;
  }
}

export const optInPolicy: { requireOptIn: () => Promise<boolean> } = {
  requireOptIn: readRequireOptIn,
};
