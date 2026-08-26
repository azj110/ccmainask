export type TargetEvaluation =
  | { configured: false; status: "not_configured" }
  | { configured: true; status: "met" | "missed"; variance: number };

export function evaluateTarget(input: {
  actual: number;
  target: number | null;
}): TargetEvaluation {
  if (input.target === null) {
    return { configured: false, status: "not_configured" };
  }

  return {
    configured: true,
    status: input.actual >= input.target ? "met" : "missed",
    variance: input.actual - input.target,
  };
}

export type ServiceUnit = {
  unitId: string;
  serviceEnabled: boolean;
  eligible: boolean;
};

export function visibleServiceCapability(
  level: "unit" | "cluster" | "group",
  units: ServiceUnit[],
): boolean {
  if (level === "unit") {
    return units.length === 1 && units[0]?.serviceEnabled === true;
  }

  return units.some((unit) => unit.serviceEnabled && unit.eligible);
}

export function eligibleAggregationUnits(units: ServiceUnit[]): string[] {
  return units
    .filter((unit) => unit.serviceEnabled && unit.eligible)
    .map((unit) => unit.unitId);
}

export type QualityEvaluation =
  | { status: "current"; suppressJudgement: false }
  | {
      status: "partial" | "unavailable";
      suppressJudgement: true;
      reason: "missing_feed" | "denominator_below_20";
    };

export function evaluateQuality(input: {
  feedAvailable: boolean;
  denominator: number | null;
}): QualityEvaluation {
  if (!input.feedAvailable) {
    return {
      status: "unavailable",
      suppressJudgement: true,
      reason: "missing_feed",
    };
  }

  if (input.denominator === null || input.denominator < 20) {
    return {
      status: "partial",
      suppressJudgement: true,
      reason: "denominator_below_20",
    };
  }

  return { status: "current", suppressJudgement: false };
}
