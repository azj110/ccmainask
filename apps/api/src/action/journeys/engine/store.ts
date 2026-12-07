/**
 * The journey engine's records (lane am-journey-engine) on the platform config table. Every record holds its
 * object under one attribute and a `version` for optimistic concurrency (a reply and the runner never
 * overwrite each other). Keys:
 *
 *  - a journey:              pk JOURNEY#J               sk <journeyId>
 *  - its versions:           pk JOURNEY#V#<journeyId>   sk v<000n>
 *  - an enrolment:           pk JOURNEY#E#<journeyId>   sk <ref>            (holds the patient ID: server only)
 *  - a patient's journeys:   pk JOURNEY#P#<ref>         sk <journeyId>
 *  - due steps:              pk JOURNEY#DUE             sk <dueAt>#<journeyId>#<ref>
 *  - the conversation log:   pk JOURNEY#C#<ref>         sk <at>#<n>
 *  - hand-offs:              pk JOURNEY#H#<journeyId>   sk <at>#<ref>
 *  - once-only claims:       pk JOURNEY#CLAIM           sk <what>
 *
 * `ref` is patientHash(patientId) from the opt-out register; logs and answers carry only that.
 */
import { randomBytes } from "node:crypto";
import type { Db, Item, Put } from "../../../octa/platform/store.js";
import type {
  ConversationEntry,
  Enrolment,
  Journey,
  JourneyVersion,
} from "./model.js";

export const JOURNEY_PK = {
  journeys: "JOURNEY#J",
  versions: (j: string) => `JOURNEY#V#${j}`,
  enrolments: (j: string) => `JOURNEY#E#${j}`,
  patient: (ref: string) => `JOURNEY#P#${ref}`,
  due: "JOURNEY#DUE",
  conversation: (ref: string) => `JOURNEY#C#${ref}`,
  handoffs: (j: string) => `JOURNEY#H#${j}`,
  claims: "JOURNEY#CLAIM",
} as const;

const vSk = (v: number) => `v${String(v).padStart(4, "0")}`;
const dueSk = (e: Pick<Enrolment, "dueAt" | "journeyId" | "ref">) =>
  `${e.dueAt}#${e.journeyId}#${e.ref}`;

export interface HandOffRecord {
  journeyId: string;
  ref: string;
  unitKey: string;
  at: string;
  urgent: boolean;
  reason: string;
  /** The worklist item made for the SLM, or null with the reason it could not be. */
  worklistItemId: string | null;
  slmId: string | null;
  crmStatus: string | null;
  /** The conversation so far as text, numbers masked. Never a phone or name from our side. */
  conversation: string;
  note: string | null;
}

async function all(db: Db, table: string, pk: string): Promise<Item[]> {
  const out: Item[] = [];
  let cursor: string | undefined;
  do {
    const page = await db.query(table, pk, {
      limit: 500,
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return out;
}

export class JourneyStore {
  constructor(
    readonly db: Db,
    readonly table: string,
  ) {}

  // ---------------------------------------------------------------- journeys and versions

  async journey(id: string): Promise<Journey | null> {
    const i = await this.db.get(this.table, JOURNEY_PK.journeys, id);
    return i ? (i.journey as Journey) : null;
  }

  async journeys(): Promise<Journey[]> {
    return (await all(this.db, this.table, JOURNEY_PK.journeys)).map(
      (i) => i.journey as Journey,
    );
  }

  private journeyPut(j: Journey, ifRev: number | null): Put {
    return {
      table: this.table,
      item: {
        pk: JOURNEY_PK.journeys,
        sk: j.journeyId,
        entity: "journey",
        version: j.rev,
        journey: j,
      },
      ...(ifRev === null ? { ifNew: true } : { ifVersion: ifRev }),
    };
  }

  private versionPut(v: JourneyVersion, ifNew = true): Put {
    return {
      table: this.table,
      item: {
        pk: JOURNEY_PK.versions(v.journeyId),
        sk: vSk(v.version),
        entity: "journey_version",
        jv: JSON.parse(JSON.stringify(v)),
      },
      ...(ifNew ? { ifNew: true } : {}),
    };
  }

  async create(j: Journey, v: JourneyVersion): Promise<boolean> {
    return this.db.transact([this.journeyPut(j, null), this.versionPut(v)]);
  }

  /** Saves a changed journey (and a new or updated version) if nobody changed it since `before`. */
  async save(
    before: Journey,
    after: Omit<Journey, "rev">,
    version?: { v: JourneyVersion; isNew: boolean },
  ): Promise<Journey | null> {
    const next: Journey = { ...after, rev: before.rev + 1 };
    const ok = await this.db.transact([
      this.journeyPut(next, before.rev),
      ...(version ? [this.versionPut(version.v, version.isNew)] : []),
    ]);
    return ok ? next : null;
  }

  async version(id: string, v: number): Promise<JourneyVersion | null> {
    const i = await this.db.get(this.table, JOURNEY_PK.versions(id), vSk(v));
    return i ? (i.jv as JourneyVersion) : null;
  }

  async versions(id: string): Promise<JourneyVersion[]> {
    return (await all(this.db, this.table, JOURNEY_PK.versions(id))).map(
      (i) => i.jv as JourneyVersion,
    );
  }

  // ---------------------------------------------------------------- enrolments

  async enrolment(journeyId: string, ref: string): Promise<Enrolment | null> {
    const i = await this.db.get(
      this.table,
      JOURNEY_PK.enrolments(journeyId),
      ref,
    );
    return i ? (i.enrolment as Enrolment) : null;
  }

  async enrolments(journeyId: string): Promise<Enrolment[]> {
    return (
      await all(this.db, this.table, JOURNEY_PK.enrolments(journeyId))
    ).map((i) => i.enrolment as Enrolment);
  }

  /** The journeys a patient is (or was) in, by their ref. */
  async journeysOf(ref: string): Promise<string[]> {
    return (await all(this.db, this.table, JOURNEY_PK.patient(ref))).map(
      (i) => i.sk,
    );
  }

  private enrolmentPuts(e: Enrolment, ifRev: number | null): Put[] {
    return [
      {
        table: this.table,
        item: {
          pk: JOURNEY_PK.enrolments(e.journeyId),
          sk: e.ref,
          entity: "journey_enrolment",
          version: e.rev,
          enrolment: e,
        },
        ...(ifRev === null ? { ifNew: true } : { ifVersion: ifRev }),
      },
      ...(e.dueAt
        ? [
            {
              table: this.table,
              item: {
                pk: JOURNEY_PK.due,
                sk: dueSk(e),
                entity: "journey_due",
                journeyId: e.journeyId,
                ref: e.ref,
              },
            },
          ]
        : []),
    ];
  }

  /** A new enrolment, once (a second enrolment of the same patient in the same journey is refused). */
  async enrol(e: Enrolment): Promise<boolean> {
    return this.db.transact([
      ...this.enrolmentPuts(e, null),
      {
        table: this.table,
        item: {
          pk: JOURNEY_PK.patient(e.ref),
          sk: e.journeyId,
          entity: "journey_patient",
        },
      },
    ]);
  }

  /** Saves a changed enrolment if nobody changed it since `before`; the due row moves with it. */
  async saveEnrolment(
    before: Enrolment,
    after: Omit<Enrolment, "rev">,
  ): Promise<Enrolment | null> {
    const next: Enrolment = { ...after, rev: before.rev + 1 };
    const puts = this.enrolmentPuts(next, before.rev);
    if (before.dueAt && (before.dueAt !== next.dueAt || !next.dueAt))
      puts.push({
        table: this.table,
        item: { pk: JOURNEY_PK.due, sk: dueSk(before) },
        remove: true,
      });
    return (await this.db.transact(puts)) ? next : null;
  }

  /** Due rows up to `until` (ISO), oldest first. */
  async due(
    until: string,
    limit: number,
  ): Promise<{ journeyId: string; ref: string; sk: string }[]> {
    const out: { journeyId: string; ref: string; sk: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, JOURNEY_PK.due, {
        limit: Math.min(500, limit),
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) {
        if (i.sk > `${until}#~`) return out;
        out.push({
          journeyId: String(i.journeyId),
          ref: String(i.ref),
          sk: i.sk,
        });
        if (out.length >= limit) return out;
      }
      cursor = page.cursor;
    } while (cursor);
    return out;
  }

  async dropDue(sk: string): Promise<void> {
    await this.db.delete(this.table, JOURNEY_PK.due, sk);
  }

  // ---------------------------------------------------------------- conversation log

  async log(ref: string, c: ConversationEntry): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: JOURNEY_PK.conversation(ref),
          sk: `${c.at}#${randomBytes(4).toString("hex")}`,
          entity: "journey_message",
          entry: c,
        },
        ifNew: true,
      },
    ]);
  }

  async conversation(ref: string): Promise<ConversationEntry[]> {
    return (await all(this.db, this.table, JOURNEY_PK.conversation(ref))).map(
      (i) => i.entry as ConversationEntry,
    );
  }

  // ---------------------------------------------------------------- hand-offs

  async putHandOff(h: HandOffRecord): Promise<void> {
    await this.db.transact([
      {
        table: this.table,
        item: {
          pk: JOURNEY_PK.handoffs(h.journeyId),
          sk: `${h.at}#${h.ref}`,
          entity: "journey_handoff",
          handoff: h,
        },
      },
    ]);
  }

  async handOffs(journeyId: string): Promise<HandOffRecord[]> {
    return (await all(this.db, this.table, JOURNEY_PK.handoffs(journeyId))).map(
      (i) => i.handoff as HandOffRecord,
    );
  }

  // ---------------------------------------------------------------- claims

  /** true the first time `what` is claimed. */
  async claim(what: string, at: string): Promise<boolean> {
    return this.db.transact([
      {
        table: this.table,
        item: { pk: JOURNEY_PK.claims, sk: what, entity: "journey_claim", at },
        ifNew: true,
      },
    ]);
  }
}
