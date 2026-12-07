/** Contract tests: the DynamoDB key design and the transition table. */
import { describe, expect, it } from "vitest";
import {
  ACTION_STATUSES,
  ACTION_TRANSITIONS,
  type Action,
} from "../../src/action/contracts.js";
import { indexDiff, indexKeys } from "../../src/action/ledger/keys.js";
import { canTransition } from "../../src/action/ledger/service.js";
import { TABLE, input, principal, setup } from "./ledger-fakes.js";

const base: Action = {
  actionId: "act-1",
  type: "performance",
  title: "Lift OP to IP",
  expectedResult: "Back above 12%",
  parentId: "act-0",
  raisedBy: "u-ceo",
  ownerId: "u-uh-ban",
  unitKey: "BAN",
  target: { kind: "unit", key: "BAN", label: "Banjara" },
  metric: null,
  verification: "raiser",
  dueDate: "2026-12-31",
  checkDate: "2027-01-07",
  status: "accepted",
  slips: 0,
  evidence: [],
  source: null,
  createdAt: "2026-12-07T04:30:00.000Z",
  updatedAt: "2026-12-07T04:30:00.000Z",
  version: 2,
};

describe("DynamoDB key design (contract)", () => {
  it("an open action has one index item per access pattern, each a single-partition read", () => {
    expect(indexKeys(base)).toEqual([
      { pk: "ACTION#RAISER#u-ceo", sk: "2026-12-07T04:30:00.000Z#act-1" },
      // am-ledger-tools: every action of a unit, for the board and lists
      { pk: "ACTION#UNITALL#BAN", sk: "2026-12-07T04:30:00.000Z#act-1" },
      { pk: "ACTION#CHILDREN#act-0", sk: "act-1" },
      { pk: "ACTION#OWNER#u-uh-ban", sk: "OPEN#2026-12-31#act-1" },
      { pk: "ACTION#UNIT#BAN", sk: "OPEN#performance#act-1" },
      { pk: "ACTION#DUE#2026-12-31", sk: "act-1" },
      { pk: "ACTION#CHECK#2027-01-07", sk: "act-1" },
    ]);
  });

  it("a finished action keeps only its tree links (and its unit's full list, am-ledger-tools)", () => {
    for (const status of ["closed", "rejected"] as const)
      expect(indexKeys({ ...base, status }).map((k) => k.pk)).toEqual([
        "ACTION#RAISER#u-ceo",
        "ACTION#UNITALL#BAN",
        "ACTION#CHILDREN#act-0",
      ]);
  });

  it("moving the due date moves the owner and due index items, and nothing else", () => {
    const d = indexDiff(base, { ...base, dueDate: "2027-01-15" });
    expect(d.remove).toEqual([
      { pk: "ACTION#OWNER#u-uh-ban", sk: "OPEN#2026-12-31#act-1" },
      { pk: "ACTION#DUE#2026-12-31", sk: "act-1" },
    ]);
    expect(d.add).toEqual([
      { pk: "ACTION#OWNER#u-uh-ban", sk: "OPEN#2027-01-15#act-1" },
      { pk: "ACTION#DUE#2027-01-15", sk: "act-1" },
    ]);
  });

  it("stored items: the action at ACTION#<id>/A, events at E#<seq>, indexes, audit; no undefined values", async () => {
    const s = setup();
    const r = await s.ledger.raise(principal("u-ceo"), input());
    expect(r.ok).toBe(true);
    const items = s.db.items(TABLE);
    const keys = items
      .map(
        (i) =>
          `${i.pk} | ${i.sk.replace(/^\d{4}-\S*?Z#/, "<at>#").replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "<uuid>")}`,
      )
      .sort();
    expect(keys).toEqual(
      [
        "ACTION#act-001 | A",
        "ACTION#act-001 | E#000001",
        "ACTION#AUDIT#2026-12-07 | <at>#<uuid>",
        "ACTION#CHECK#2027-01-07 | act-001",
        "ACTION#DUE#2026-12-31 | act-001",
        "ACTION#OWNER#u-uh-ban | OPEN#2026-12-31#act-001",
        "ACTION#RAISER#u-ceo | <at>#act-001",
        "ACTION#UNIT#BAN | OPEN#performance#act-001",
        "ACTION#UNITALL#BAN | <at>#act-001", // am-ledger-tools
      ].sort(),
    );
    for (const i of items)
      expect(JSON.stringify(i)).toBe(
        JSON.stringify(JSON.parse(JSON.stringify(i))),
      );
  });

  it("reads: owner's open, unit open by type (the cap count), due for check on a day", async () => {
    const s = setup();
    await s.ledger.raise(principal("u-ceo"), input());
    await s.ledger.raise(
      principal("u-ceo"),
      input({ type: "process", title: "Process one" }),
    );
    expect((await s.ledger.store.ownerOpen("u-uh-ban")).length).toBe(2);
    expect(await s.ledger.store.unitOpenCount("BAN", "performance")).toBe(1);
    expect((await s.ledger.store.unitOpen("BAN")).length).toBe(2);
    expect((await s.ledger.store.dueForCheck("2027-01-07")).length).toBe(2);
    expect((await s.ledger.store.dueOn("2026-12-31")).length).toBe(2);
    expect(await s.ledger.store.dueForCheck("2027-01-08")).toEqual([]);
  });
});

describe("Transitions (contract)", () => {
  it("canTransition is exactly ACTION_TRANSITIONS", () => {
    for (const from of ACTION_STATUSES)
      for (const to of ACTION_STATUSES)
        expect(canTransition(from, to)).toBe(
          ACTION_TRANSITIONS[from].includes(to),
        );
  });

  it("closed and rejected are terminal: every write is refused", async () => {
    const s = setup();
    const P = principal;
    const r = await s.ledger.raise(P("u-ceo"), input());
    if (!r.ok) throw new Error(r.message);
    await s.ledger.reject(P("u-uh-ban"), r.action.actionId, "Not needed now");
    const id = r.action.actionId;
    const attempts = [
      await s.ledger.accept(P("u-uh-ban"), id),
      await s.ledger.reject(P("u-uh-ban"), id, "again please"),
      await s.ledger.start(P("u-uh-ban"), id),
      await s.ledger.claimDone(P("u-uh-ban"), id),
      await s.ledger.reopen(P("u-uh-ban"), id, { dueDate: "2027-01-31" }),
      await s.ledger.escalate(
        { kind: "system", job: "overdue" },
        id,
        "Overdue",
      ),
      await s.ledger.close({ kind: "system", job: "verification" }, id),
      await s.ledger.recordVerification("verification", id, {
        status: "landed",
        measured: 12,
      }),
      await s.ledger.addEvidence(P("u-uh-ban"), id, { text: "late" }),
    ];
    for (const a of attempts) expect(a.ok).toBe(false);
    expect((await s.ledger.get(id))!.thread.map((e) => e.kind)).toEqual([
      "created",
      "rejected",
    ]);
  });
});
