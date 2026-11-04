// ponytail: synthetic sandbox data until real governed sources are wired.
// Everything here is deterministic — seeded by unit + period — so filters
// appear to work and numbers stay internally consistent (captured <= billed,
// converted + lost + pipeline = advised, shares sum to ~100%).
import type { ShellUrlState } from "../../shell/types.js";

type DemoSeedState = Pick<ShellUrlState, "unit" | "from" | "to">;

function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createRng(state: DemoSeedState, salt: string): () => number {
  let seed = hashSeed(
    `${state.unit ?? "group"}|${state.from}|${state.to}|${salt}`,
  );
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function intBetween(rng: () => number, min: number, max: number): number {
  return Math.floor(min + rng() * (max - min + 1));
}

function fracBetween(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString("en-IN");
}

export function formatPct(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function formatLacs(value: number): string {
  return `₹${value.toFixed(1)} L`;
}

export const DEMO_DEPARTMENTS = [
  "Cardiology",
  "Orthopaedics",
  "Oncology",
  "Neurology",
  "Gastroenterology",
  "Urology",
  "General Surgery",
  "Pulmonology",
] as const;

export const DEMO_DOCTORS = [
  "Dr. Meera Nair",
  "Dr. Arjun Rao",
  "Dr. Kavitha Iyer",
  "Dr. Sanjay Menon",
  "Dr. Priya Sharma",
  "Dr. Rahul Verma",
] as const;

export const DEMO_SLMS = [
  "Anita Joseph",
  "Ravi Kumar",
  "Deepa Pillai",
  "Mohammed Faisal",
  "Lakshmi Devi",
] as const;

export const DEMO_COORDINATORS = [
  "Suresh Babu",
  "Nisha Thomas",
  "Vinod Shetty",
  "Rekha Menon",
] as const;

// ponytail: synthetic targets for the overview summary cards; replace with a
// governed configuration source when one exists.
export const DEMO_TARGETS: Record<string, string> = {
  U1: "16.0%",
  U2: "1,450",
  U3: "28,000",
  U15: "3.0%",
};

export type DemoTrendPoint = { label: string; value: string; share: number };

export function buildTrendSeries(
  state: DemoSeedState,
  title: string,
  base: number,
  isPercent: boolean,
): DemoTrendPoint[] {
  const rng = createRng(state, `trend:${title}`);
  const anchor = new Date(`${state.to}T00:00:00`);
  const points: DemoTrendPoint[] = [];
  for (let back = 5; back >= 0; back -= 1) {
    const month = new Date(anchor.getFullYear(), anchor.getMonth() - back, 1);
    const value = base * fracBetween(rng, 0.82, 1.12);
    points.push({
      label: month.toLocaleDateString("en-IN", {
        month: "short",
        year: "2-digit",
      }),
      value: isPercent ? formatPct(value) : formatCount(value),
      share: value,
    });
  }
  const max = Math.max(...points.map((point) => point.share));
  return points.map((point) => ({
    ...point,
    share: Math.round((point.share / max) * 100),
  }));
}

function splitWeights(rng: () => number, count: number): number[] {
  const raw = Array.from({ length: count }, () => fracBetween(rng, 0.5, 1.5));
  const total = raw.reduce((sum, weight) => sum + weight, 0);
  return raw.map((weight) => weight / total);
}

export type ComplianceDemo = {
  billed: number;
  captured: number;
  complianceRate: number;
  octaShare: number;
  capNotBilled: number;
  billedNotCap: number;
  deptRows: Array<{
    department: string;
    billed: number;
    captured: number;
    compliance: number;
    octaSplit: string;
    opdShare: number;
  }>;
  coordinatorRows: Array<{
    coordinator: string;
    department: string;
    doctor: string;
    billed: number;
    captured: number;
    compliance: number;
  }>;
};

export function buildComplianceDemo(state: DemoSeedState): ComplianceDemo {
  const rng = createRng(state, "compliance");
  const billed = intBetween(rng, 9500, 16500);
  const captured = Math.round(billed * fracBetween(rng, 0.78, 0.92));
  const octaShare = fracBetween(rng, 55, 75);
  const capNotBilled = intBetween(rng, 40, 160);
  const weights = splitWeights(rng, DEMO_DEPARTMENTS.length);
  const deptRows = DEMO_DEPARTMENTS.map((department, index) => {
    const deptBilled = Math.round(billed * weights[index]);
    const deptCaptured = Math.round(deptBilled * fracBetween(rng, 0.72, 0.95));
    const octa = intBetween(rng, 50, 80);
    return {
      department,
      billed: deptBilled,
      captured: deptCaptured,
      compliance: (deptCaptured / deptBilled) * 100,
      octaSplit: `${octa} / ${100 - octa}`,
      opdShare: weights[index] * 100,
    };
  });
  const coordinatorRows = DEMO_COORDINATORS.map((coordinator, index) => {
    const coordBilled = intBetween(rng, 600, 1800);
    const coordCaptured = Math.round(coordBilled * fracBetween(rng, 0.7, 0.96));
    return {
      coordinator,
      department: DEMO_DEPARTMENTS[index % DEMO_DEPARTMENTS.length],
      doctor: DEMO_DOCTORS[index % DEMO_DOCTORS.length],
      billed: coordBilled,
      captured: coordCaptured,
      compliance: (coordCaptured / coordBilled) * 100,
    };
  });
  return {
    billed,
    captured,
    complianceRate: (captured / billed) * 100,
    octaShare,
    capNotBilled,
    billedNotCap: billed - captured,
    deptRows,
    coordinatorRows,
  };
}

export type ConversionDemo = {
  billed: number;
  captured: number;
  advised: number;
  converted: number;
  pipeline: number;
  lost: number;
  hisAdmitted: number;
  reportRows: Array<{
    department: string;
    billed: number;
    admittedHis: number;
    revenueLacs: number;
    captured: number;
    advised: number;
    admittedFromAdvised: number;
    lost: number;
    pipeline: number;
    pipelineValueLacs: number;
    spillover: number;
  }>;
  opp: {
    billed: number;
    rxIssued: number;
    filledInHouse: number;
    filledOutside: number;
  };
};

export function buildConversionDemo(state: DemoSeedState): ConversionDemo {
  const rng = createRng(state, "conversion");
  const billed = intBetween(rng, 9500, 16500);
  const captured = Math.round(billed * fracBetween(rng, 0.78, 0.92));
  const advised = Math.round(captured * fracBetween(rng, 0.08, 0.13));
  const converted = Math.round(advised * fracBetween(rng, 0.38, 0.52));
  const lost = Math.round(advised * fracBetween(rng, 0.18, 0.28));
  const pipeline = advised - converted - lost;
  const hisAdmitted = converted + intBetween(rng, 10, 60);
  const weights = splitWeights(rng, DEMO_DEPARTMENTS.length);
  const reportRows = DEMO_DEPARTMENTS.map((department, index) => {
    const rowBilled = Math.round(billed * weights[index]);
    const rowCaptured = Math.round(rowBilled * fracBetween(rng, 0.72, 0.95));
    const rowAdvised = Math.round(rowCaptured * fracBetween(rng, 0.07, 0.14));
    const rowConverted = Math.round(rowAdvised * fracBetween(rng, 0.35, 0.55));
    const rowLost = Math.round(rowAdvised * fracBetween(rng, 0.15, 0.3));
    return {
      department,
      billed: rowBilled,
      admittedHis: rowConverted + intBetween(rng, 0, 8),
      revenueLacs: rowConverted * fracBetween(rng, 1.1, 2.4),
      captured: rowCaptured,
      advised: rowAdvised,
      admittedFromAdvised: rowConverted,
      lost: rowLost,
      pipeline: Math.max(rowAdvised - rowConverted - rowLost, 0),
      pipelineValueLacs:
        Math.max(rowAdvised - rowConverted - rowLost, 0) *
        fracBetween(rng, 1.0, 2.2),
      spillover: intBetween(rng, 0, 6),
    };
  });
  const rxIssued = Math.round(billed * fracBetween(rng, 0.6, 0.8));
  const filledInHouse = Math.round(rxIssued * fracBetween(rng, 0.55, 0.75));
  return {
    billed,
    captured,
    advised,
    converted,
    pipeline,
    lost,
    hisAdmitted,
    reportRows,
    opp: {
      billed,
      rxIssued,
      filledInHouse,
      filledOutside: rxIssued - filledInHouse,
    },
  };
}

export type PipelineDemo = {
  volume: number;
  valueLacs: number;
  avgLeadAgeDays: number;
  stalePct: number;
  estimatePct: number;
  notMarked: number;
  slmRows: Array<{
    slm: string;
    department: string;
    doctor: string;
    volume: number;
    volShare: number;
    valueLacs: number;
    valueShare: number;
    avgLeadAge: number;
  }>;
};

export function buildPipelineDemo(state: DemoSeedState): PipelineDemo {
  const rng = createRng(state, "pipeline");
  const volume = intBetween(rng, 120, 320);
  const valueLacs = volume * fracBetween(rng, 1.2, 2.4);
  const weights = splitWeights(rng, DEMO_SLMS.length);
  const valueWeights = splitWeights(rng, DEMO_SLMS.length);
  const slmRows = DEMO_SLMS.map((slm, index) => ({
    slm,
    department: DEMO_DEPARTMENTS[index % DEMO_DEPARTMENTS.length],
    doctor: DEMO_DOCTORS[index % DEMO_DOCTORS.length],
    volume: Math.round(volume * weights[index]),
    volShare: weights[index] * 100,
    valueLacs: valueLacs * valueWeights[index],
    valueShare: valueWeights[index] * 100,
    avgLeadAge: intBetween(rng, 4, 21),
  }));
  return {
    volume,
    valueLacs,
    avgLeadAgeDays: intBetween(rng, 6, 14),
    stalePct: fracBetween(rng, 12, 30),
    estimatePct: fracBetween(rng, 55, 85),
    notMarked: intBetween(rng, 8, 40),
    slmRows,
  };
}

export type SlmDemo = {
  outputs: Record<string, string>;
  periodRows: Array<{ metric: string; values: string[] }>;
  callCoverageRows: Array<{ metric: string; values: string[] }>;
  convertedRows: Array<{ metric: string; values: string[] }>;
  detailRows: Array<{
    slm: string;
    captured: number;
    advised: number;
    won: number;
    lost: number;
    pipeline: number;
    capturePct: number;
    advisedToIpPct: number;
  }>;
};

export function buildSlmDemo(state: DemoSeedState): SlmDemo {
  const rng = createRng(state, "slm");
  const captured = intBetween(rng, 7500, 14500);
  const advised = Math.round(captured * fracBetween(rng, 0.08, 0.13));
  const won = Math.round(advised * fracBetween(rng, 0.38, 0.52));
  const lost = Math.round(advised * fracBetween(rng, 0.18, 0.28));
  const pipeline = advised - won - lost;
  const pipelineValue = pipeline * fracBetween(rng, 1.2, 2.2);
  const outputs: Record<string, string> = {
    "Total OPD Captured": formatCount(captured),
    "Total Advised Leads": formatCount(advised),
    Won: formatCount(won),
    Lost: formatCount(lost),
    Pipeline: formatCount(pipeline),
    "Pipeline Value": formatLacs(pipelineValue),
    "SLM Incentive": formatLacs(won * fracBetween(rng, 0.02, 0.05)),
  };
  const series = (base: number, isPercent: boolean, salt: string) => {
    const seriesRng = createRng(state, `slm:${salt}`);
    return Array.from({ length: 6 }, () => {
      const value = base * fracBetween(seriesRng, 0.82, 1.12);
      return isPercent ? formatPct(value) : formatCount(value);
    });
  };
  const periodRows = [
    { metric: "Advised Leads", values: series(advised, false, "advised") },
    { metric: "Won", values: series(won, false, "won") },
    { metric: "Won %", values: series((won / advised) * 100, true, "wonpct") },
    { metric: "Pipeline", values: series(pipeline, false, "pipe") },
  ];
  const callCoverageRows = [
    { metric: "Leads called within 48h %", values: series(82, true, "cc48") },
    { metric: "Follow-ups completed %", values: series(74, true, "ccfu") },
  ];
  const convertedRows = [
    {
      metric: "Organic",
      values: series(won * 0.4, false, "org").slice(0, 4),
    },
    {
      metric: "SLM-driven",
      values: series(won * 0.6, false, "slmdrv").slice(0, 4),
    },
  ];
  const weights = splitWeights(rng, DEMO_SLMS.length);
  const detailRows = DEMO_SLMS.map((slm, index) => {
    const rowCaptured = Math.round(captured * weights[index]);
    const rowAdvised = Math.round(rowCaptured * fracBetween(rng, 0.07, 0.14));
    const rowWon = Math.round(rowAdvised * fracBetween(rng, 0.35, 0.55));
    const rowLost = Math.round(rowAdvised * fracBetween(rng, 0.15, 0.3));
    return {
      slm,
      captured: rowCaptured,
      advised: rowAdvised,
      won: rowWon,
      lost: rowLost,
      pipeline: Math.max(rowAdvised - rowWon - rowLost, 0),
      capturePct: fracBetween(rng, 72, 95),
      advisedToIpPct: rowAdvised > 0 ? (rowWon / rowAdvised) * 100 : 0,
    };
  });
  return { outputs, periodRows, callCoverageRows, convertedRows, detailRows };
}

export type AdvisedDemo = {
  serviceValues: Record<string, string>;
  deptRows: Array<{
    department: string;
    captured: number;
    advised: number;
    admittedPct: number;
    bic: number;
  }>;
};

export function buildAdvisedDemo(state: DemoSeedState): AdvisedDemo {
  const rng = createRng(state, "advised");
  const serviceValues: Record<string, string> = {
    opip: formatPct(fracBetween(rng, 8, 13)),
    opp: formatPct(fracBetween(rng, 14, 24)),
    pet: formatPct(fracBetween(rng, 1.5, 4)),
    ct: formatPct(fracBetween(rng, 10, 18)),
    mri: formatPct(fracBetween(rng, 6, 12)),
    pharm: formatPct(fracBetween(rng, 55, 75)),
    lab: formatPct(fracBetween(rng, 40, 60)),
  };
  const captured = intBetween(rng, 7500, 14500);
  const weights = splitWeights(rng, DEMO_DEPARTMENTS.length);
  const deptRows = DEMO_DEPARTMENTS.map((department, index) => {
    const rowCaptured = Math.round(captured * weights[index]);
    const rowAdvised = Math.round(rowCaptured * fracBetween(rng, 0.07, 0.14));
    return {
      department,
      captured: rowCaptured,
      advised: rowAdvised,
      admittedPct: fracBetween(rng, 35, 55),
      bic: intBetween(rng, 0, 12),
    };
  });
  return { serviceValues, deptRows };
}
