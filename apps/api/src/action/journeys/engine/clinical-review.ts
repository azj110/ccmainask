/**
 * The clinical lead's one-time wording review (lane am-journey-gaps, PRD Flow 3.6, playbook F3 step 2 and F7).
 *
 * - A journey is a clinical cohort when its audience names specialties. While setting
 *   `journeys.clinical_review` is on, such a journey fails validation (`clinical_review_required`) until a
 *   clinical lead or medical director of its units has reviewed its wording, so it cannot be approved or
 *   launched. A test run on the test numbers does not need it.
 * - "Once" means once per cohort and wording: the review is kept under the cohort (units and specialties) and a
 *   hash of the message wording (texts, templates and their params, button labels). Another journey to the same
 *   cohort with the same wording needs no new review; changed wording needs one.
 * - Who: roles `clinical-lead` and `medical-director` whose units cover the journey's. A principal carries no
 *   specialty yet, so any clinical lead of those units may review (open item for the owner).
 * - The review is written once (append-only) and to the locked record; it is never edited or removed.
 */
import { createHash } from "node:crypto";
import type { ActionRole } from "../../contracts.js";
import type { Db } from "../../../octa/platform/store.js";
import type { JourneySpec, MessageStep } from "./model.js";

export const REVIEW_ROLES: readonly ActionRole[] = [
  "clinical-lead",
  "medical-director",
];

export const REVIEW_PK = "JOURNEY#REVIEW";

const sha = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

/** Whether the journey's audience is a clinical cohort (it names specialties). */
export const isClinicalCohort = (spec: JourneySpec) =>
  !!spec.audience.specialties?.length;

/** The cohort a review covers: units and specialties, order and case ignored. */
export const cohortKey = (spec: JourneySpec) =>
  sha({
    units: [...spec.unitKeys].sort(),
    specialties: (spec.audience.specialties ?? [])
      .map((s) => s.trim().toLowerCase())
      .sort(),
  });

/** The wording a review covers: every message's text, template and params, and button labels. */
export const reviewWordingHash = (spec: JourneySpec) =>
  sha(
    spec.steps
      .filter((s): s is MessageStep => s.kind === "message")
      .map((s) => ({
        text: s.text,
        template: s.template ?? null,
        buttons: (s.buttons ?? []).map((b) => b.label),
      })),
  );

export interface ClinicalReview {
  cohortKey: string;
  wordingHash: string;
  by: string;
  role: ActionRole;
  at: string;
  journeyId: string;
  version: number;
  units: string[];
  specialties: string[];
  note: string | null;
}

export class ReviewStore {
  constructor(
    private readonly db: Db,
    private readonly table: string,
  ) {}

  private sk = (cohort: string, wording: string) => `${cohort}#${wording}`;

  async find(spec: JourneySpec): Promise<ClinicalReview | null> {
    const i = await this.db.get(
      this.table,
      REVIEW_PK,
      this.sk(cohortKey(spec), reviewWordingHash(spec)),
    );
    return i ? (i.review as ClinicalReview) : null;
  }

  /** Writes the review once; false when one already stands for this cohort and wording. */
  async put(r: ClinicalReview): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: {
          pk: REVIEW_PK,
          sk: this.sk(r.cohortKey, r.wordingHash),
          entity: "journey_clinical_review",
          review: r,
        },
        ifNew: true,
      },
    ]);
  }
}
