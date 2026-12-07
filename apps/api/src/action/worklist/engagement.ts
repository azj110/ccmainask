/**
 * Whether an SLM engaged with their worklist (lane am-worklist-ui; PRD Flow 2.1 edge cases). A list counts as
 * engaged once it was opened (the website page, WhatsApp "Show list", or any reply) or any of its leads was
 * answered or verified in the CRM. Shared by the jobs (the 14:00 reminder, the silent flag), the unit worklist
 * page and the Unit Head's digest, so all three say the same thing. Reads the worklist store only.
 */
import { addDays } from "../settings/calendar.js";
import type { ItemRecord, Opened, WorklistStore } from "./store.js";

export const answered = (r: ItemRecord) =>
  r.item.code !== undefined || r.item.status === "verified";

/** Items not worked yet: no reply, not verified, not dropped. */
export const notWorked = (r: ItemRecord) =>
  r.item.code === undefined &&
  ["queued", "sent", "escalated", "not_verified"].includes(r.item.status);

export async function listEngagement(
  store: WorklistStore,
  slmId: string,
  unitKey: string,
  day: string,
): Promise<{ opened: Opened | null; items: ItemRecord[]; engaged: boolean }> {
  const items = (await store.items(slmId, day)).filter(
    (r) => r.item.unitKey === unitKey,
  );
  const opened = await store.opened(slmId, day);
  return { opened, items, engaged: !!opened || items.some(answered) };
}

/**
 * The SLM's last `n` sent lists before `before`, newest first, when none of them was opened or answered;
 * null when they engaged with any of them, or fewer than `n` lists were sent in the look-back.
 */
export async function silentListDays(
  store: WorklistStore,
  slmId: string,
  unitKey: string,
  before: string,
  n: number,
  lookbackDays: number,
): Promise<string[] | null> {
  const days: string[] = [];
  for (let i = 1; i <= lookbackDays && days.length < n; i += 1) {
    const day = addDays(before, -i);
    const s = await store.summary(unitKey, day, slmId);
    if (!s || !s.sentAt || !s.count) continue;
    if ((await listEngagement(store, slmId, unitKey, day)).engaged) return null;
    days.push(day);
  }
  return days.length === n ? days : null;
}
