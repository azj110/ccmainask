/** Acceptance tests for the action ledger, one block per Phase 1 story (GIVEN / WHEN / THEN). */
import { describe, expect, it } from "vitest";
import type { Action } from "../../src/action/contracts.js";
import type { LedgerResult } from "../../src/action/ledger/types.js";
import { TABLE, input, principal, raiserInput, setup } from "./ledger-fakes.js";

const ok = (r: LedgerResult): Action => {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message}`);
  return r.action;
};
const P = principal;

/** Raise as the CEO, accepted by the BAN Unit Head. */
async function accepted(s: ReturnType<typeof setup>, over = {}) {
  const a = ok(await s.ledger.raise(P("u-ceo"), input(over)));
  return ok(await s.ledger.accept(P(a.ownerId), a.actionId));
}

describe("US-1.1 Raise an action", () => {
  it("GIVEN a leader and a person in scope WHEN they raise THEN it awaits acceptance, the owner is notified, and the record shows who raised it", async () => {
    const s = setup();
    const r = await s.ledger.raise(P("u-ceo"), input(), "claude");
    const a = ok(r);
    expect(a.status).toBe("proposed");
    expect(a.raisedBy).toBe("u-ceo");
    expect(a.ownerId).toBe("u-uh-ban");
    expect(s.sent).toEqual([
      expect.objectContaining({
        kind: "action_new",
        toUserId: "u-uh-ban",
        actionId: a.actionId,
        link: `/octa/actions/${a.actionId}`,
      }),
    ]);
    const got = await s.ledger.get(a.actionId);
    expect(got!.thread).toEqual([
      expect.objectContaining({
        seq: 1,
        kind: "created",
        actor: "u-ceo",
        channel: "claude",
      }),
    ]);
    const audit = s.db.items(TABLE).filter((i) => i.entity === "audit");
    expect(audit).toEqual([
      expect.objectContaining({ actor: "u-ceo", action: "action.created" }),
    ]);
  });

  it("refuses a due date in the past (Flow 1.1)", async () => {
    const s = setup();
    const r = await s.ledger.raise(
      P("u-ceo"),
      input({ dueDate: "2026-12-06" }),
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "refused",
      code: "due_in_past",
    });
    expect(s.db.items(TABLE)).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
  });

  it("refuses a data-verified action without a metric", async () => {
    const s = setup();
    const r = await s.ledger.raise(P("u-ceo"), input({ metric: null }));
    expect(r).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("warns of a near-duplicate open action (same unit, target and measure) before confirming", async () => {
    const s = setup();
    const first = ok(await s.ledger.raise(P("u-ceo"), input()));
    const preview = await s.ledger.previewRaise(
      P("u-ch"),
      input({ title: "Cardiology conversion push" }),
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.warnings).toHaveLength(1);
    expect(preview.warnings[0]).toContain(first.actionId);
    // The preview writes nothing.
    expect(s.db.items(TABLE).filter((i) => i.entity === "action")).toHaveLength(
      1,
    );
    // A different measure is not a duplicate.
    const other = await s.ledger.previewRaise(
      P("u-ch"),
      input({
        metric: {
          measure: "advised_pct",
          baseline: null,
          target: 40,
          measured: null,
        },
      }),
    );
    expect(other.ok && other.warnings).toEqual([]);
    // A rejected action no longer counts.
    ok(await s.ledger.reject(P("u-uh-ban"), first.actionId, "Not this month"));
    const after = await s.ledger.previewRaise(P("u-ch"), input());
    expect(after.ok && after.warnings).toEqual([]);
  });
});

describe("US-1.2 Refuse an out-of-scope owner", () => {
  it("GIVEN a leader WHEN they name an owner outside their units or reporting line THEN nothing is created and the reason is stated", async () => {
    const s = setup();
    // The BAN Unit Head names the MAL Unit Head (other unit, not in their line).
    const r = await s.ledger.raise(
      P("u-uh-ban"),
      input({ ownerId: "u-uh-mal", unitKey: "BAN" }),
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "out_of_scope",
      code: "owner_out_of_scope",
    });
    if (!r.ok) expect(r.message).toContain("u-uh-mal");
    expect(s.db.items(TABLE)).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
  });

  it("refuses a unit outside the raiser's scope", async () => {
    const s = setup();
    const r = await s.ledger.raise(
      P("u-uh-ban"),
      input({ unitKey: "MAL", ownerId: "u-uh-mal" }),
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "out_of_scope",
      code: "unit_out_of_scope",
    });
  });

  it("refuses an unknown owner", async () => {
    const s = setup();
    const r = await s.ledger.raise(P("u-ceo"), input({ ownerId: "u-nobody" }));
    expect(r).toMatchObject({ ok: false, code: "owner_unknown" });
  });

  it("allows an owner in the raiser's reporting line, and an owner who holds the unit", async () => {
    const s = setup();
    ok(await s.ledger.raise(P("u-uh-ban"), input({ ownerId: "u-slm-ban" })));
    ok(
      await s.ledger.raise(
        P("u-ch"),
        input({ ownerId: "u-uh-mal", unitKey: "MAL" }),
      ),
    );
  });
});

describe("US-1.3 Cascade", () => {
  it("GIVEN an accepted action WHEN its owner adds a child for a report THEN the child links to the parent and appears in the raiser's tree", async () => {
    const s = setup();
    const parent = await accepted(s);
    const r = await s.ledger.addChild(
      P("u-uh-ban"),
      parent.actionId,
      input({
        ownerId: "u-slm-ban",
        title: "Call back advised cardiology patients",
      }),
    );
    const child = ok(r);
    expect(child.parentId).toBe(parent.actionId);
    expect(child.raisedBy).toBe("u-uh-ban");
    expect(child.status).toBe("proposed");
    const tree = await s.ledger.tree("u-ceo");
    expect(tree).toHaveLength(1);
    expect(tree[0]!.action.actionId).toBe(parent.actionId);
    expect(tree[0]!.children.map((c) => c.action.actionId)).toEqual([
      child.actionId,
    ]);
    const parentThread = (await s.ledger.get(parent.actionId))!.thread;
    expect(parentThread.at(-1)).toMatchObject({
      kind: "child_added",
      actor: "u-uh-ban",
    });
    expect(s.sent.at(-1)).toMatchObject({
      kind: "action_new",
      toUserId: "u-slm-ban",
    });
  });

  it("refuses a child for someone who does not report to the owner, or from someone who is not the owner", async () => {
    const s = setup();
    const parent = await accepted(s);
    expect(
      await s.ledger.addChild(
        P("u-uh-ban"),
        parent.actionId,
        input({ ownerId: "u-uh-mal", unitKey: "BAN" }),
      ),
    ).toMatchObject({ ok: false, code: "owner_out_of_scope" });
    expect(
      await s.ledger.addChild(
        P("u-ch"),
        parent.actionId,
        input({ ownerId: "u-slm-ban" }),
      ),
    ).toMatchObject({ ok: false, code: "not_owner" });
  });

  it("refuses a child on a proposal that is not yet accepted", async () => {
    const s = setup();
    const p = ok(await s.ledger.raise(P("u-ceo"), input()));
    expect(
      await s.ledger.addChild(
        P("u-uh-ban"),
        p.actionId,
        input({ ownerId: "u-slm-ban" }),
      ),
    ).toMatchObject({ ok: false, code: "parent_not_active" });
  });
});

describe("US-1.4 Parent waits for children", () => {
  it("GIVEN a parent with open children WHEN its owner claims done THEN the claim is refused until every child is closed", async () => {
    const s = setup();
    const parent = await accepted(s, {
      verification: "raiser",
      metric: null,
      type: "process",
    });
    ok(
      await s.ledger.addEvidence(P("u-uh-ban"), parent.actionId, {
        text: "Huddles running",
      }),
    );
    const child = ok(
      await s.ledger.addChild(
        P("u-uh-ban"),
        parent.actionId,
        raiserInput({ ownerId: "u-slm-ban" }),
      ),
    );
    const refused = await s.ledger.claimDone(P("u-uh-ban"), parent.actionId);
    expect(refused).toMatchObject({ ok: false, code: "children_open" });
    if (!refused.ok) expect(refused.message).toContain(child.actionId);

    // Close the child: accept, evidence, claim, raiser confirms.
    ok(await s.ledger.accept(P("u-slm-ban"), child.actionId));
    ok(
      await s.ledger.addEvidence(P("u-slm-ban"), child.actionId, {
        attachmentKey: "evidence/act-002/minutes.pdf",
      }),
    );
    ok(await s.ledger.claimDone(P("u-slm-ban"), child.actionId));
    expect(
      ok(await s.ledger.confirmDone(P("u-uh-ban"), child.actionId)).status,
    ).toBe("closed");

    expect(
      ok(await s.ledger.claimDone(P("u-uh-ban"), parent.actionId)).status,
    ).toBe("done_claimed");
  });
});

describe("US-1.8 Accept, edit, reject", () => {
  const proposal = async (s: ReturnType<typeof setup>) =>
    ok(
      await s.ledger.propose("detection", input(), {
        rule: "conversion_drop",
        settingsVersion: 4,
      }),
    );

  it("GIVEN a server proposal WHEN the Unit Head accepts THEN its status changes", async () => {
    const s = setup();
    const p = await proposal(s);
    expect(p.raisedBy).toBe("system:detection");
    expect(p.source).toEqual({ rule: "conversion_drop", settingsVersion: 4 });
    const a = ok(await s.ledger.accept(P("u-uh-ban"), p.actionId));
    expect(a.status).toBe("accepted");
    expect((await s.ledger.get(p.actionId))!.thread.at(-1)).toMatchObject({
      kind: "accepted",
      actor: "u-uh-ban",
    });
  });

  it("WHEN they edit THEN the original values are kept in history", async () => {
    const s = setup();
    const p = await proposal(s);
    const e = ok(
      await s.ledger.edit(P("u-uh-ban"), p.actionId, {
        dueDate: "2027-01-15",
        title: "Lift cardiology OP to IP at Banjara",
      }),
    );
    expect(e.dueDate).toBe("2027-01-15");
    expect(e.status).toBe("proposed");
    const ev = (await s.ledger.get(p.actionId))!.thread.at(-1)!;
    expect(ev.kind).toBe("edited");
    expect(ev.before).toEqual({
      dueDate: "2026-12-31",
      title: "Lift cardiology OP to IP",
    });
    expect(ev.after).toEqual({
      dueDate: "2027-01-15",
      title: "Lift cardiology OP to IP at Banjara",
    });
  });

  it("WHEN they reject THEN a reason is required", async () => {
    const s = setup();
    const p = await proposal(s);
    expect(
      await s.ledger.reject(P("u-uh-ban"), p.actionId, "  "),
    ).toMatchObject({
      ok: false,
      code: "reason_required",
    });
    const r = ok(
      await s.ledger.reject(
        P("u-uh-ban"),
        p.actionId,
        "Cardiologist on leave this month",
      ),
    );
    expect(r.status).toBe("rejected");
    expect((await s.ledger.get(p.actionId))!.thread.at(-1)).toMatchObject({
      kind: "rejected",
      reason: "Cardiologist on leave this month",
    });
  });

  it("a leader above can decide a proposal in their scope; one outside cannot", async () => {
    const s = setup();
    const p = await proposal(s);
    expect(await s.ledger.accept(P("u-uh-mal"), p.actionId)).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    expect(ok(await s.ledger.accept(P("u-ch"), p.actionId)).status).toBe(
      "accepted",
    );
  });

  // am-actions-ux (playbook C13): reassigning after acceptance is now allowed; the status stays.
  it("refuses an edit after the action is finished; reassigns an accepted one", async () => {
    const s = setup();
    const a = await accepted(s);
    const moved = ok(
      await s.ledger.edit(P("u-ceo"), a.actionId, { ownerId: "u-slm-ban" }),
    );
    expect(moved).toMatchObject({ ownerId: "u-slm-ban", status: "accepted" });
    const p = ok(
      await s.ledger.raise(P("u-ceo"), input({ title: "Another one" })),
    );
    ok(
      await s.ledger.reject(
        P("u-uh-ban"),
        p.actionId,
        "Duplicate of the first",
      ),
    );
    expect(
      await s.ledger.edit(P("u-ceo"), p.actionId, { title: "Changed" }),
    ).toMatchObject({
      ok: false,
      code: "not_editable",
    });
  });
});

describe("US-1.10 Update and evidence", () => {
  it("GIVEN the owner WHEN they add a note, a file or a status THEN each is in the thread with author, channel and time", async () => {
    const s = setup();
    const a = await accepted(s);
    ok(
      await s.ledger.comment(
        P("u-uh-ban"),
        a.actionId,
        "Spoke to the cardiology team",
        { channel: "website" },
      ),
    );
    ok(
      await s.ledger.addEvidence(
        P("u-uh-ban"),
        a.actionId,
        { attachmentKey: "evidence/act-001/plan.pdf" },
        "email",
      ),
    );
    ok(await s.ledger.start(P("u-uh-ban"), a.actionId, "claude"));
    const t = (await s.ledger.get(a.actionId))!.thread;
    expect(t.map((e) => [e.kind, e.actor, e.channel])).toEqual([
      ["created", "u-ceo", "claude"],
      ["accepted", "u-uh-ban", "website"],
      ["comment", "u-uh-ban", "website"],
      ["evidence", "u-uh-ban", "email"],
      ["status", "u-uh-ban", "claude"],
    ]);
    for (const e of t) expect(e.at).toBe(s.clock.now.toISOString());
    expect(t[3]!.attachmentKey).toBe("evidence/act-001/plan.pdf");
    expect(t.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await s.ledger.store.get(a.actionId))!.status).toBe("in_progress");
  });

  it("refuses evidence from someone other than the owner, and evidence with no note or file", async () => {
    const s = setup();
    const a = await accepted(s);
    expect(
      await s.ledger.addEvidence(P("u-ceo"), a.actionId, { text: "x" }),
    ).toMatchObject({
      ok: false,
      code: "not_owner",
    });
    expect(
      await s.ledger.addEvidence(P("u-uh-ban"), a.actionId, {}),
    ).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
    expect(
      await s.ledger.addEvidence(P("u-uh-ban"), a.actionId, {
        attachmentKey: "../../etc/passwd x",
      }),
    ).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("mentions are notified; a comment from outside the unit's scope is refused", async () => {
    const s = setup();
    const a = await accepted(s);
    s.sent.length = 0;
    ok(
      await s.ledger.comment(
        P("u-uh-ban"),
        a.actionId,
        "Can you check the list?",
        { mentions: ["u-slm-ban"] },
      ),
    );
    expect(s.sent.map((n) => n.toUserId).sort()).toEqual([
      "u-ceo",
      "u-slm-ban",
    ]);
    expect(
      await s.ledger.comment(P("u-uh-mal"), a.actionId, "hello"),
    ).toMatchObject({
      ok: false,
      reason: "out_of_scope",
    });
  });
});

describe("US-1.11 Claim done", () => {
  it("GIVEN an action the data cannot verify WHEN the owner claims done without evidence THEN it is refused and evidence requested", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), raiserInput()));
    ok(await s.ledger.accept(P("u-uh-ban"), a.actionId));
    const r = await s.ledger.claimDone(P("u-uh-ban"), a.actionId);
    expect(r).toMatchObject({ ok: false, code: "evidence_required" });
    if (!r.ok) expect(r.message).toMatch(/evidence/i);
    expect((await s.ledger.store.get(a.actionId))!.status).toBe("accepted");

    ok(
      await s.ledger.addEvidence(P("u-uh-ban"), a.actionId, {
        text: "Minutes for 10 days attached",
      }),
    );
    s.sent.length = 0;
    expect(ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId)).status).toBe(
      "done_claimed",
    );
    expect(s.sent).toEqual([
      expect.objectContaining({ kind: "verify_request", toUserId: "u-ceo" }),
    ]);
  });

  it("a data-verified action may claim without evidence; it waits for the data", async () => {
    const s = setup();
    const a = await accepted(s);
    expect(ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId)).status).toBe(
      "done_claimed",
    );
  });

  it("only the owner claims, and a proposal cannot be claimed", async () => {
    const s = setup();
    const p = ok(await s.ledger.raise(P("u-ceo"), input()));
    expect(await s.ledger.claimDone(P("u-uh-ban"), p.actionId)).toMatchObject({
      ok: false,
      reason: "invalid_transition",
    });
    ok(await s.ledger.accept(P("u-uh-ban"), p.actionId));
    expect(await s.ledger.claimDone(P("u-ceo"), p.actionId)).toMatchObject({
      ok: false,
      code: "not_owner",
    });
  });
});

describe("US-1.14 Raiser confirms", () => {
  async function claimed(s: ReturnType<typeof setup>) {
    const a = ok(await s.ledger.raise(P("u-ceo"), raiserInput()));
    ok(await s.ledger.accept(P("u-uh-ban"), a.actionId));
    ok(
      await s.ledger.addEvidence(P("u-uh-ban"), a.actionId, {
        text: "Done, see minutes",
      }),
    );
    return ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId));
  }

  it("GIVEN a claim with evidence WHEN the raiser confirms THEN it closes", async () => {
    const s = setup();
    const a = await claimed(s);
    const c = ok(await s.ledger.confirmDone(P("u-ceo"), a.actionId));
    expect(c.status).toBe("closed");
    expect(
      (await s.ledger.get(a.actionId))!.thread.slice(-2).map((e) => e.kind),
    ).toEqual(["confirmed_by_raiser", "closed"]);
    expect(await s.ledger.store.ownerOpen("u-uh-ban")).toEqual([]);
  });

  it("WHEN the raiser rejects THEN it reopens with the raiser's reason", async () => {
    const s = setup();
    const a = await claimed(s);
    expect(await s.ledger.rejectDone(P("u-ceo"), a.actionId, "")).toMatchObject(
      { ok: false, code: "reason_required" },
    );
    const r = ok(
      await s.ledger.rejectDone(
        P("u-ceo"),
        a.actionId,
        "Minutes cover only 3 days",
      ),
    );
    expect(r.status).toBe("in_progress");
    expect((await s.ledger.get(a.actionId))!.thread.at(-1)).toMatchObject({
      kind: "rejected_by_raiser",
      reason: "Minutes cover only 3 days",
    });
    expect(s.sent.at(-1)).toMatchObject({ toUserId: "u-uh-ban" });
  });

  it("only the raiser confirms, and only raiser-verified claims", async () => {
    const s = setup();
    const a = await claimed(s);
    expect(await s.ledger.confirmDone(P("u-ch"), a.actionId)).toMatchObject({
      ok: false,
      code: "not_raiser",
    });
    const d = await accepted(s, { title: "Data one" });
    ok(await s.ledger.claimDone(P("u-uh-ban"), d.actionId));
    expect(await s.ledger.confirmDone(P("u-ceo"), d.actionId)).toMatchObject({
      ok: false,
      code: "data_verified",
    });
  });
});

describe("US-1.15 Slip and escalate", () => {
  async function claimedData(
    s: ReturnType<typeof setup>,
    owner = "u-uh-ban",
    unitKey = "BAN",
  ) {
    const a = ok(
      await s.ledger.raise(P("u-ceo"), input({ ownerId: owner, unitKey })),
    );
    ok(await s.ledger.accept(P(owner), a.actionId));
    return ok(await s.ledger.claimDone(P(owner), a.actionId));
  }

  it("GIVEN a slipped action WHEN it slips a second time THEN it escalates to the owner's manager", async () => {
    const s = setup();
    const a = await claimedData(s);
    const first = ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "slipped",
        measured: 10.1,
      }),
    );
    expect(first).toMatchObject({ status: "slipped", slips: 1 });
    expect(first.metric!.measured).toBe(10.1);

    // Reopens once with a new date.
    const re = ok(
      await s.ledger.reopen(P("u-uh-ban"), a.actionId, {
        dueDate: "2027-01-31",
        checkDate: "2027-02-07",
      }),
    );
    expect(re).toMatchObject({ status: "in_progress", dueDate: "2027-01-31" });
    ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId));
    s.sent.length = 0;
    const second = ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "slipped",
        measured: 10.4,
      }),
    );
    expect(second).toMatchObject({ status: "escalated", slips: 2 });
    const t = (await s.ledger.get(a.actionId))!.thread;
    expect(t.slice(-2).map((e) => [e.kind, e.actor])).toEqual([
      ["verified", "system:verification"],
      ["escalated", "system:verification"],
    ]);
    expect(t.at(-1)!.mentions).toEqual(["u-ch"]);
    expect(s.sent).toContainEqual(
      expect.objectContaining({ kind: "escalation", toUserId: "u-ch" }),
    );
  });

  it("escalates to the Group CEO where no manager is recorded", async () => {
    const s = setup();
    const a = await claimedData(s, "u-uh-viz", "VIZ");
    ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "slipped",
        measured: 8,
      }),
    );
    ok(
      await s.ledger.reopen(P("u-uh-viz"), a.actionId, {
        dueDate: "2027-01-31",
      }),
    );
    ok(await s.ledger.claimDone(P("u-uh-viz"), a.actionId));
    ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "slipped",
        measured: 8,
      }),
    );
    expect(s.sent).toContainEqual(
      expect.objectContaining({ kind: "escalation", toUserId: "u-ceo" }),
    );
  });

  it("refuses to escalate when neither a manager nor a Group CEO is known (null, not a guess)", async () => {
    const s = setup({ ceo: null });
    const a = ok(
      await s.ledger.raise(
        P("u-uh-viz"),
        input({ ownerId: "u-uh-viz", unitKey: "VIZ" }),
      ),
    );
    ok(await s.ledger.accept(P("u-uh-viz"), a.actionId));
    expect(
      await s.ledger.escalate(
        { kind: "system", job: "overdue" },
        a.actionId,
        "Overdue 5 days",
      ),
    ).toMatchObject({ ok: false, code: "no_escalation_target" });
  });

  it("a slipped action reopens only once, never with a past date", async () => {
    const s = setup();
    const a = await claimedData(s);
    ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "slipped",
        measured: 10,
      }),
    );
    expect(
      await s.ledger.reopen(P("u-uh-ban"), a.actionId, {
        dueDate: "2026-12-01",
      }),
    ).toMatchObject({
      ok: false,
      code: "due_in_past",
    });
    expect(
      await s.ledger.reopen(P("u-slm-ban"), a.actionId, {
        dueDate: "2027-01-31",
      }),
    ).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
  });

  it("an unknown measured value needs a reason; awaiting data then lands; landed closes", async () => {
    const s = setup();
    const a = await claimedData(s);
    expect(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "awaiting_data",
        measured: null,
      }),
    ).toMatchObject({ ok: false, code: "reason_required" });
    const w = ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "awaiting_data",
        measured: null,
        reason: "90-day window matures on 2027-03-31",
      }),
    );
    expect(w.metric!.measured).toBeNull();
    ok(
      await s.ledger.recordVerification("verification", a.actionId, {
        status: "landed",
        measured: 12.6,
      }),
    );
    expect(
      await s.ledger.close(
        { kind: "user", principal: P("u-uh-ban"), channel: "website" },
        a.actionId,
      ),
    ).toMatchObject({ ok: false, code: "not_allowed" });
    const c = ok(
      await s.ledger.close(
        { kind: "user", principal: P("u-ceo"), channel: "website" },
        a.actionId,
      ),
    );
    expect(c.status).toBe("closed");
  });

  it("manual escalation by the raiser; the manager sends it back to work or closes it", async () => {
    const s = setup();
    const a = await accepted(s);
    expect(
      await s.ledger.escalate(
        { kind: "user", principal: P("u-slm-ban"), channel: "website" },
        a.actionId,
        "Stuck",
      ),
    ).toMatchObject({ ok: false, code: "not_allowed" });
    const e = ok(
      await s.ledger.escalate(
        { kind: "user", principal: P("u-ceo"), channel: "claude" },
        a.actionId,
        "No movement in 2 weeks",
      ),
    );
    expect(e.status).toBe("escalated");
    expect(
      await s.ledger.resumeEscalated(P("u-uh-mal"), a.actionId, "2027-01-15"),
    ).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    const back = ok(
      await s.ledger.resumeEscalated(P("u-ch"), a.actionId, "2027-01-15"),
    );
    expect(back).toMatchObject({
      status: "in_progress",
      dueDate: "2027-01-15",
    });
  });
});

describe("Notify failures never undo a committed change", () => {
  it("a throwing notifier still leaves the action raised", async () => {
    const s = setup();
    const { Ledger } = await import("../../src/action/ledger/service.js");
    const { directory, scopeCheck } = await import("./ledger-fakes.js");
    const ledger = new Ledger({
      db: s.db,
      table: TABLE,
      scopeCheck,
      directory: directory(),
      notify: async () => {
        throw new Error("smtp down");
      },
      now: () => s.clock.now,
    });
    const r = await ledger.raise(P("u-ceo"), input());
    expect(r.ok).toBe(true);
  });
});

describe("Optimistic concurrency", () => {
  it("a stale write is refused as a conflict and writes nothing", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    const stale = (await s.ledger.store.get(a.actionId))!;
    ok(await s.ledger.accept(P("u-uh-ban"), a.actionId));
    const ev = {
      actionId: a.actionId,
      seq: stale.version + 1,
      kind: "comment" as const,
      actor: "u-uh-ban",
      channel: "website" as const,
      at: s.clock.now.toISOString(),
    };
    const wrote = await s.ledger.store.commit([
      {
        before: stale,
        after: { ...stale, version: stale.version + 1 },
        events: [ev],
      },
    ]);
    expect(wrote).toBe(false);
    expect((await s.ledger.get(a.actionId))!.thread.map((e) => e.kind)).toEqual(
      ["created", "accepted"],
    );
  });
});

describe("No patient identifiers in notices", () => {
  it("notices carry a link and the action text only", async () => {
    const s = setup();
    const a = await accepted(s);
    ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId));
    for (const n of s.sent) {
      expect(Object.keys(n).sort()).toEqual([
        "actionId",
        "kind",
        "link",
        "summary",
        "toUserId",
      ]);
      expect(n.link).toMatch(/^\/octa\/actions\/[A-Za-z0-9%_-]+$/);
    }
  });
});

describe("Notice kinds (integrator, am-review C-R2)", () => {
  it("GIVEN an action is accepted and claimed WHEN notices go out THEN updates are action_update, never action_reminder", async () => {
    const s = setup();
    const a = await accepted(s);
    ok(await s.ledger.claimDone(P("u-uh-ban"), a.actionId));
    const kinds = s.sent.map((n) => n.kind);
    expect(kinds).toContain("action_new");
    expect(kinds).toContain("action_update");
    expect(kinds).not.toContain("action_reminder");
  });
});
