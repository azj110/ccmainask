import type { buildPagePayload } from "./projection.js";

/**
 * What a page reads after first paint, applied in this order, each with its own budget. A failed
 * request costs only its own figures: the browser merges these answers and never swaps its payload.
 * Measured on arete1 (16 windows, all units): visits and service 6.9 s, leads 5.7 s, headline 4.8 s,
 * so they fit a 12 s budget apart and not together. Parallel measured barely better on this cluster,
 * so the browser keeps at most two in flight (runtime.js loadLate): with the figure cache most answers
 * are round trips, and a cold page still sends the cluster no more than two reads at once.
 */
export type LatePart = "leads" | "headline" | "service" | "mom";
export type LateRequest = { detail: "service" | "history"; part?: LatePart };

export function lateRequests(
  _base: "op" | "advised",
  role: string,
): LateRequest[] {
  // A doctor's page reads its own figures, with its services, and has no trends here.
  if (role === "doctor") return [];
  return [
    { detail: "service" },
    { detail: "history", part: "leads" },
    // Both bases: OP to IP is a trend of its own on the Advised base. Its statements don't read the
    // base, so with the cache on this is the OP base's entry, and its own 12 s request when cold.
    { detail: "history", part: "headline" },
    { detail: "history", part: "service" },
    // No "mom" read: the Reports section reads the month-on-month grid itself (sections.ts momGrid),
    // so a later engine read can no longer overwrite it with a grid missing those columns.
  ];
}

// usg has no card: only its monthly series (kpiSeries.usg) rides with the services' history read.
const SERVICE_CARDS = [
  "pet",
  "ct",
  "mri",
  "pharm",
  "lab",
  "opp",
  "linac",
  "usg",
];
const CURRENT_FIELDS = [
  "note",
  "currentValue",
  "status",
  "reason",
  "numerator",
  "denominator",
];
const HISTORY_FIELDS = ["series", "previousValue", "comparisonLabel"];
/** With a card's history: the previous period's counts, for the Number view. */
const CARD_HISTORY_FIELDS = [
  ...HISTORY_FIELDS,
  "previousNumerator",
  "previousDenominator",
];

type Payload = ReturnType<typeof buildPagePayload>;
type Card = Record<string, unknown> & { key: string };
type Scorecard = {
  cmdKpis?: Card[];
  kpiSeries?: Record<string, unknown>;
  kpiCounts?: Record<string, unknown>;
  matrix?: Record<string, unknown>;
  momRows?: Record<string, [string, unknown[] | null, string][]>;
  admissionVolume?: Record<string, unknown>;
};
/** Series by Command MoM service and row position: a row belongs to the read that fills it. */
type MomCells = Record<string, Record<number, unknown[]>>;
export type LateResult = {
  schemaVersion: "v21.1";
  detail: LateRequest["detail"];
  part?: LatePart;
  status: "available" | "source_unavailable";
  /** Card fields by card key, on the page's own card row. */
  home: Record<string, Record<string, unknown>>;
  scorecards: {
    scope: "units" | "scopes";
    name: string;
    cards: Record<string, Record<string, unknown>>;
    patch: Record<string, unknown>;
    mom?: MomCells;
  }[];
  services: Record<string, Record<string, unknown>>;
  /** Plain objects, merged into the payload. Never holds a current-window figure of another part. */
  patch: Record<string, unknown>;
  available: string[];
  unavailable: Record<string, string>;
};

export const lateUnavailable = (
  detail: LateRequest["detail"],
  part?: LatePart,
): LateResult => ({
  schemaVersion: "v21.1",
  detail,
  ...(part ? { part } : {}),
  status: "source_unavailable",
  home: {},
  scorecards: [],
  services: {},
  patch: {},
  available: [],
  unavailable: {},
});

const pick = (source: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.map((key) => [key, source[key] ?? null]));
const cardFields = (
  rows: Card[] | undefined,
  keys: string[],
  fields: string[],
) =>
  Object.fromEntries(
    (rows ?? [])
      .filter((card) => keys.includes(card.key))
      .map((card) => [card.key, pick(card, fields)]),
  );
const someKeys = (
  source: Record<string, unknown> | undefined,
  keys: string[],
) =>
  Object.fromEntries(
    Object.entries(source ?? {}).filter(([key]) => keys.includes(key)),
  );

/** The cards one history part fully answers: a card needing another part's statement stays out. */
function historyCards(part: LatePart, base: "op" | "advised"): string[] {
  if (part === "mom") return [];
  if (part === "service") return SERVICE_CARDS;
  // The Advised base's own opip card is advised to IP, read with the leads.
  if (part === "headline") return base === "op" ? ["opip"] : [];
  return base === "advised"
    ? ["compliance", "advrate", "opip"]
    : ["compliance", "advrate"];
}
/**
 * Row order is payload.ts momRows: first the capture row, read with the leads; then Admission's
 * advised-to-IP (leads), OP-to-IP with ER and OP-to-IP without ER (both headline), or a
 * service's own conversion.
 */
function momRowPart(service: string, index: number): LatePart | null {
  if (index === 0) return "leads";
  if (service === "Admission")
    return index === 1
      ? "leads"
      : index === 2 || index === 3
        ? "headline"
        : null;
  return index === 1 ? "service" : null;
}
function momCells(card: Scorecard, part: LatePart): MomCells {
  const cells: MomCells = {};
  for (const [service, rows] of Object.entries(card.momRows ?? {}))
    rows.forEach(([, values], index) => {
      if (values && momRowPart(service, index) === part)
        (cells[service] ??= {})[index] = values;
    });
  return cells;
}
const MATRIX_KEY: Record<string, string> = {
  pet: "oppet",
  ct: "opct",
  mri: "opmri",
  pharm: "oppharm",
  lab: "oplab",
  opp: "opopp",
  linac: "oplinac",
};

/** Only the figures this read owns, taken from a payload built on nothing else. */
export function latePatch(
  payload: Payload,
  request: LateRequest,
  base: "op" | "advised",
): LateResult {
  const current = request.detail === "service";
  const cards = current ? SERVICE_CARDS : historyCards(request.part!, base);
  const fields = current ? CURRENT_FIELDS : CARD_HISTORY_FIELDS;
  // The Compliance card's EMR captures before, with the leads read as its own previous figure is.
  const withEmr = (rows: Card[] | undefined) => {
    const out = cardFields(rows, cards, fields);
    const card = rows?.find((c) => c.key === "compliance");
    if (request.part === "leads" && out.compliance && card) {
      out.compliance.emrPrevious = card.emrPrevious ?? null;
      out.compliance.previousCaptured = card.previousCaptured ?? null;
    }
    return out;
  };
  const scorecardPatch = (card: Scorecard) =>
    current
      ? {
          matrix: someKeys(
            card.matrix as Record<string, unknown> | undefined,
            // USG's rate (the league's USG tab) comes from the same flags read as OPP and LINAC.
            [...cards.map((key) => MATRIX_KEY[key]!), "opusg"],
          ),
        }
      : {
          ...(card.kpiSeries
            ? { kpiSeries: someKeys(card.kpiSeries, cards) }
            : {}),
          // EMR's captures are the leads read's, as the Compliance card is.
          ...(card.kpiCounts
            ? {
                kpiCounts: someKeys(card.kpiCounts, [
                  ...cards,
                  ...(request.part === "leads" ? ["emr"] : []),
                ]),
              }
            : {}),
          // The Admission Volume card's previous period and trend come with the history reads, as
          // the other cards' do. Only filled fields travel, so a read without them never blanks it.
          ...(card.admissionVolume
            ? {
                admissionVolume: Object.fromEntries(
                  HISTORY_FIELDS.flatMap((field) => {
                    const v = card.admissionVolume![field];
                    const filled = Array.isArray(v)
                      ? v.some((x) => x !== null)
                      : v !== null && v !== undefined;
                    return filled ? [[field, v]] : [];
                  }),
                ),
              }
            : {}),
        };
  const scorecards: LateResult["scorecards"] = (
    [
      ["units", payload.units],
      ["scopes", payload.scopes],
    ] as ["units" | "scopes", Record<string, Scorecard>][]
  ).flatMap(([scope, group]) =>
    Object.entries(group).map(([name, card]) => ({
      scope,
      name,
      cards: withEmr(card.cmdKpis),
      patch: scorecardPatch(card),
      ...(request.part ? { mom: momCells(card, request.part) } : {}),
    })),
  );
  const services = Object.fromEntries(
    (payload.advised.services as unknown as Card[])
      .filter((service) => cards.includes(String(service.id)))
      .map((service) => [
        String(service.id),
        pick(service, current ? ["status", "sub"] : ["series"]),
      ]),
  );
  // This read holds the billing dates too, so it can state them when core ran out of time first.
  const patch: Record<string, unknown> = current
    ? { meta: { freshness: payload.meta.freshness } }
    : {};
  const available: string[] = [];
  if (!current) {
    const db = payload.db;
    const part = request.part!;
    const opipHere = cards.includes("opip");
    if (part !== "mom") available.push("trends", "cmdMom");
    if (part === "mom") {
      const reports = payload.reports as {
        momHeaders: unknown[];
        momData: unknown[];
      };
      if (reports.momData.length) {
        patch.reports = {
          momHeaders: reports.momHeaders,
          momData: reports.momData,
        };
        available.push("reportsMom");
      }
    } else if (part === "leads") {
      // This read holds the visits and the leads, so every monthly count and rate on them is its own.
      const {
        billed,
        capPct,
        advPct,
        lostPct,
        advIP,
        matched,
        captured,
        advised,
        admitted,
        lost,
      } = db.conversion.trend;
      Object.assign(patch, {
        db: {
          compliance: {
            trend: {
              capture: db.compliance.trend.capture,
              billed: db.compliance.trend.billed,
              captured: db.compliance.trend.captured,
              matched: db.compliance.trend.matched,
            },
          },
          slm: {
            monthly: {
              rxCapture: db.slm.monthly.rxCapture,
              advIP: db.slm.monthly.advIP,
            },
          },
          conversion: {
            trend: {
              billed,
              capPct,
              advPct,
              lostPct,
              advIP,
              matched,
              captured,
              advised,
              admitted,
              lost,
            },
          },
        },
      });
    } else if (part === "headline") {
      Object.assign(patch, {
        db: {
          // Both pages draw K20 (with ER) and K21 (without ER) by month from this one read.
          conversion: {
            trend: {
              opipER: db.conversion.trend.opipER,
              opipNoER: db.conversion.trend.opipNoER,
              hisAdm: db.conversion.trend.hisAdm,
              headlineAdmitted: db.conversion.trend.headlineAdmitted,
              headlineBilled: db.conversion.trend.headlineBilled,
              admittingAdmitted: db.conversion.trend.admittingAdmitted,
            },
          },
          slm: {
            monthly: {
              opipER: db.slm.monthly.opipER,
              opipNoER: db.slm.monthly.opipNoER,
            },
          },
        },
      });
    }
    if (opipHere) {
      patch.advised = {
        detail: { opip: { trend: payload.advised.detail.opip.trend } },
      };
      patch.cmdMom = { Admission: payload.cmdMom.Admission };
    } else if (part === "service") patch.cmdMom = { CT: payload.cmdMom.CT };
  }
  return {
    schemaVersion: "v21.1",
    detail: request.detail,
    ...(request.part ? { part: request.part } : {}),
    status: "available",
    home: withEmr(payload.cmdKpis as unknown as Card[]),
    scorecards,
    services,
    patch,
    available,
    unavailable: {},
  };
}
