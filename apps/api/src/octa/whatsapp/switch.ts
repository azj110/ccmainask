import { deps } from "../platform/store.js";
import { WA_KEYS } from "./keys.js";

/** W0.2: WhatsApp sending is off until an admin turns it on. Anything unreadable reads as off. */
export async function whatsappSendingOn(): Promise<boolean> {
  try {
    const current = await deps.db.get(
      deps.tables.config,
      WA_KEYS.switch,
      "CURRENT",
    );
    return (
      (current?.value as { enabled?: unknown } | undefined)?.enabled === true
    );
  } catch {
    return false;
  }
}
