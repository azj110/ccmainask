import { deps } from "../platform/store.js";
import type { CatalogueField } from "./types.js";

/**
 * The only values a WhatsApp template may carry (PRD W2.2): totals, rates and where they belong.
 * There is no patient field here and none may be added; wa-templates.test.ts proves it. A template
 * body names these by key (`{{unit}}`); anything else in braces is refused.
 */
export const CATALOGUE: readonly CatalogueField[] = Object.freeze([
  { key: "unit", label: "Unit (hospital)", sample: "Hitech City" },
  { key: "cluster", label: "Cluster", sample: "Hyderabad" },
  { key: "kpi_name", label: "KPI name", sample: "OP to IP conversion" },
  { key: "kpi_value", label: "KPI value", sample: "18.4%" },
  { key: "target", label: "Target", sample: "22%" },
  { key: "change", label: "Change", sample: "-1.2 pts" },
  { key: "period", label: "Period", sample: "Nov 2026" },
  { key: "date", label: "Date", sample: "30 Nov 2026" },
  {
    key: "cc_link",
    label: "Command Center link",
    sample: "https://commandcenter.example/octa",
  },
  { key: "first_name", label: "Recipient's first name", sample: "Ravi" },
]);

/** Fields that may end a link button (a page suffix such as the unit). */
export const SUFFIX_FIELDS: readonly string[] = Object.freeze([
  "unit",
  "cluster",
  "period",
  "date",
]);

export const catalogueField = (key: string): CatalogueField | undefined =>
  CATALOGUE.find((f) => f.key === key);

/**
 * Link buttons must open the Command Center. Its address is the app's existing public URL
 * (`deps.appUrl`: OCTA_APP_URL, else ALLOWED_ORIGIN), without a trailing slash; "" when unknown.
 */
export const linkBase = (): string => deps.appUrl.trim().replace(/\/+$/, "");

/** Does this URL open the Command Center? */
export function opensCommandCenter(url: string): boolean {
  const base = linkBase();
  if (!base) return false;
  return url === base || ["/", "?", "#"].some((c) => url.startsWith(base + c));
}
