/**
 * Keys of the worklist's records in the platform config table (DynamoDB single table, `deps.tables.config`).
 * Every record carries `entity` so a scan can tell them apart. No record holds a patient name, phone or UHID:
 * a lead is its CRM lead id (the OCTA ticket id).
 *
 *  - one SLM's list for a day:     pk WORKLIST#LIST#<slmId>      sk <day>#<rank 3 digits>   (the items)
 *  - a unit's lists for a day:     pk WORKLIST#UNIT#<unitKey>    sk <day>#<slmId>           (summary)
 *  - a lead's open episode:        pk WORKLIST#LEAD#<unitKey>    sk <crmLeadId>             (first listed)
 *  - a 48-hour escalation:         pk WORKLIST#ESC#<unitKey>     sk <crmLeadId>#<firstListedOn>
 *  - once-per-day claims:          pk WORKLIST#CLAIM             sk <step>#<day>#<scope>
 *  - a list first opened (am-worklist-ui): pk WORKLIST#OPEN#<slmId>  sk <day>
 *  - an SLM flagged silent (am-worklist-ui): pk WORKLIST#SILENT#<unitKey> sk <day>#<slmId>
 */

export const listPk = (slmId: string) => `WORKLIST#LIST#${slmId}`;
export const itemSk = (day: string, rank: number) =>
  `${day}#${String(rank).padStart(3, "0")}`;
export const unitPk = (unitKey: string) => `WORKLIST#UNIT#${unitKey}`;
export const unitSk = (day: string, slmId: string) => `${day}#${slmId}`;
export const leadPk = (unitKey: string) => `WORKLIST#LEAD#${unitKey}`;
export const escPk = (unitKey: string) => `WORKLIST#ESC#${unitKey}`;
export const escSk = (crmLeadId: string, firstListedOn: string) =>
  `${crmLeadId}#${firstListedOn}`;
export const CLAIM_PK = "WORKLIST#CLAIM";
export const claimSk = (step: string, day: string, scope: string) =>
  `${step}#${day}#${scope}`;

// --- am-worklist-ui --- when a list was first opened, and the SLMs flagged silent
export const openPk = (slmId: string) => `WORKLIST#OPEN#${slmId}`;
export const silentPk = (unitKey: string) => `WORKLIST#SILENT#${unitKey}`;
export const silentSk = (day: string, slmId: string) => `${day}#${slmId}`;
// --- end am-worklist-ui ---

/** `~` is in no user id (octa users' id pattern) and no day, so an item id splits back without guessing. */
const SEP = "~";

/** An item's id: its SLM, day and rank, so the record is found with one get. */
export const itemId = (slmId: string, day: string, rank: number) =>
  [slmId, day, String(rank)].join(SEP);

export function parseItemId(
  id: string,
): { slmId: string; day: string; rank: number } | null {
  const parts = id.split(SEP);
  if (parts.length !== 3) return null;
  const [slmId, day, rank] = parts as [string, string, string];
  const n = Number(rank);
  if (!slmId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (!Number.isInteger(n) || n < 1 || n > 999) return null;
  return { slmId, day, rank: n };
}
