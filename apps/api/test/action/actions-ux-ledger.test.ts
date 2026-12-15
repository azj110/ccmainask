/**
 * Lane am-actions-ux: cancel, delete (soft) and restore on the ledger, and who sees what (GIVEN / WHEN / THEN).
 * Invented people and units only (ledger-fakes).
 */
import { describe, expect, it } from "vitest";
import type { Action } from "../../src/action/contracts.js";
import type { LedgerResult } from "../../src/action/ledger/types.js";
import { isOpen } from "../../src/action/ledger/keys.js";
import {
  mayCancel,
  mayDelete,
  permissions,
  visible,
} from "../../src/action/tools/access.js";
import { TABLE, input, principal, raiserInput, setup } from "./ledger-fakes.js";

const ok = (r: LedgerResult): Action => {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message}`);
  return r.action;
};
const P = principal;
const facts = { openChildren: 0, escalatedTo: null, hasReports: false };

async function accepted(s: ReturnType<typeof setup>, over = {}) {
  const a = ok(await s.ledger.raise(P("u-ceo"), input(over)));
  return ok(await s.ledger.accept(P(a.ownerId), a.actionId));
}

describe("Delete: a proposal raised by mistake", () => {
  it("GIVEN a leader's own proposal WHEN they delete it with a reason THEN it leaves every open list, the owner is told, and the thread keeps the reason", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    s.sent.length = 0;
    const d = ok(
      await s.ledger.remove(
        P("u-ceo"),
        a.actionId,
        "Raised for the wrong unit",
      ),
    );
    expect(d.status).toBe("deleted");
    expect(isOpen(d.status)).toBe(false);
    expect(await s.ledger.store.ownerOpen("u-uh-ban")).toEqual([]);
    expect(await s.ledger.store.unitOpenCount("BAN", "performance")).toBe(0);
    expect((await s.ledger.get(a.actionId))!.thread.at(-1)).toMatchObject({
      kind: "deleted",
      reason: "Raised for the wrong unit",
      actor: "u-ceo",
    });
    expect(s.sent).toEqual([
      expect.objectContaining({
        toUserId: "u-uh-ban",
        summary: expect.stringMatching(/^Withdrawn/),
      }),
    ]);
    expect(
      s.db
        .items(TABLE)
        .some((i) => i.entity === "audit" && i.action === "action.deleted"),
    ).toBe(true);
  });

  it("refuses a delete without a reason, by someone else, after acceptance, and for a proposal from the data", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    expect(await s.ledger.remove(P("u-ceo"), a.actionId, "")).toMatchObject({
      code: "reason_required",
    });
    expect(
      await s.ledger.remove(P("u-uh-ban"), a.actionId, "Not mine"),
    ).toMatchObject({ code: "not_allowed" });
    ok(await s.ledger.accept(P("u-uh-ban"), a.actionId));
    expect(
      await s.ledger.remove(P("u-ceo"), a.actionId, "Too late"),
    ).toMatchObject({ code: "not_deletable" });
    const sys = ok(
      await s.ledger.propose("detection", input({ title: "From the data" }), {
        rule: "r",
        settingsVersion: 1,
      }),
    );
    expect(
      await s.ledger.remove(P("u-admin"), sys.actionId, "Not needed"),
    ).toMatchObject({
      code: "not_allowed",
    });
  });

  it("GIVEN a deleted action WHEN a process admin restores it inside the window THEN it is a proposal again; outside the window it is refused", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    ok(await s.ledger.remove(P("u-ceo"), a.actionId, "Raised twice"));
    expect(await s.ledger.restore(P("u-ceo"), a.actionId, 30)).toMatchObject({
      code: "not_allowed",
    });
    const r = ok(await s.ledger.restore(P("u-admin"), a.actionId, 30));
    expect(r.status).toBe("proposed");
    expect(
      (await s.ledger.store.ownerOpen("u-uh-ban")).map((x) => x.actionId),
    ).toEqual([a.actionId]);
    ok(await s.ledger.remove(P("u-ceo"), a.actionId, "Raised twice, really"));
    s.clock.now = new Date(s.clock.now.getTime() + 31 * 86_400_000);
    expect(await s.ledger.restore(P("u-admin"), a.actionId, 30)).toMatchObject({
      code: "restore_window_passed",
    });
  });

  it("a deleted action is seen only by its raiser and process admins in scope", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    const d = ok(await s.ledger.remove(P("u-ceo"), a.actionId, "Raised twice"));
    expect(visible(P("u-ceo"), d)).toBe(true);
    expect(visible(P("u-admin"), d)).toBe(true);
    expect(visible(P("u-uh-ban"), d)).toBe(false);
    expect(visible(P("u-ch"), d)).toBe(false);
    expect(permissions(P("u-admin"), d, facts).allowed).toContain("restore");
    expect(permissions(P("u-ceo"), d, facts).allowed).not.toContain("restore");
  });
});

describe("Cancel: a live action, with a reason (playbook C13)", () => {
  it("GIVEN an accepted action WHEN the raiser cancels it THEN it is cancelled, out of open lists, owner and raiser told", async () => {
    const s = setup();
    const a = await accepted(s);
    s.sent.length = 0;
    const c = ok(
      await s.ledger.cancel(
        P("u-ceo"),
        a.actionId,
        "The specialty moved to another unit",
      ),
    );
    expect(c.status).toBe("cancelled");
    expect(await s.ledger.store.ownerOpen("u-uh-ban")).toEqual([]);
    expect(s.sent.map((n) => n.toUserId)).toEqual(["u-uh-ban"]);
    expect((await s.ledger.get(a.actionId))!.thread.at(-1)).toMatchObject({
      kind: "cancelled",
      reason: "The specialty moved to another unit",
    });
    expect(await s.ledger.accept(P("u-uh-ban"), a.actionId)).toMatchObject({
      ok: false,
    });
  });

  it("the owner cannot cancel work given to them; a leader above, a Unit Head or a process admin in scope can", async () => {
    const s = setup();
    const a = await accepted(s);
    expect(
      await s.ledger.cancel(P("u-uh-ban"), a.actionId, "I don't want it"),
    ).toMatchObject({
      code: "not_allowed",
    });
    expect(
      await s.ledger.cancel(P("u-uh-mal"), a.actionId, "Not my unit"),
    ).toMatchObject({
      code: "not_allowed",
    });
    expect(
      ok(await s.ledger.cancel(P("u-review"), a.actionId, "Process review"))
        .status,
    ).toBe("cancelled");
    expect(mayCancel(P("u-uh-ban"), a)).toBe(false);
    expect(mayCancel(P("u-ch"), a)).toBe(true);
    expect(mayCancel(P("u-admin"), a)).toBe(true);
  });

  it("GIVEN a parent with an open child WHEN it is cancelled without cascade THEN refused; with cascade THEN both cancel in one write", async () => {
    const s = setup();
    const parent = await accepted(s, {
      type: "process",
      metric: null,
      verification: "raiser",
      checkDate: null,
    });
    const child = ok(
      await s.ledger.addChild(
        P("u-uh-ban"),
        parent.actionId,
        raiserInput({ ownerId: "u-slm-ban" }),
      ),
    );
    expect(
      await s.ledger.cancel(P("u-ceo"), parent.actionId, "Not needed now"),
    ).toMatchObject({
      code: "children_open",
    });
    ok(
      await s.ledger.cancel(P("u-ceo"), parent.actionId, "Not needed now", {
        cascade: true,
      }),
    );
    const kid = (await s.ledger.get(child.actionId))!;
    expect(kid.action.status).toBe("cancelled");
    expect(kid.thread.at(-1)).toMatchObject({
      kind: "cancelled",
      reason: "Not needed now",
    });
  });

  it("offers Delete on a proposal to its raiser, Cancel on live actions, and never both", async () => {
    const s = setup();
    const a = ok(await s.ledger.raise(P("u-ceo"), input()));
    expect(mayDelete(P("u-ceo"), a)).toBe(true);
    const ops = permissions(P("u-ceo"), a, facts).allowed;
    expect(ops).toContain("delete");
    expect(ops).not.toContain("cancel");
    const b = ok(await s.ledger.accept(P("u-uh-ban"), a.actionId));
    const after = permissions(P("u-ceo"), b, facts).allowed;
    expect(after).toContain("cancel");
    expect(after).not.toContain("delete");
    expect(permissions(P("u-uh-ban"), b, facts).allowed).not.toContain(
      "cancel",
    );
  });
});

describe("Edit (US-1.8, C13)", () => {
  it("a process admin in scope can edit; the history keeps the old values", async () => {
    const s = setup();
    const a = await accepted(s);
    const e = ok(
      await s.ledger.edit(P("u-admin"), a.actionId, {
        title: "Lift cardiology OP to IP to 12%",
        dueDate: "2027-01-15",
      }),
    );
    expect(e.title).toBe("Lift cardiology OP to IP to 12%");
    expect((await s.ledger.get(a.actionId))!.thread.at(-1)).toMatchObject({
      kind: "edited",
      before: { title: "Lift cardiology OP to IP", dueDate: "2026-12-31" },
      after: {
        title: "Lift cardiology OP to IP to 12%",
        dueDate: "2027-01-15",
      },
    });
    expect(
      await s.ledger.edit(P("u-uh-mal"), a.actionId, { title: "Nope nope" }),
    ).toMatchObject({
      code: "not_allowed",
    });
  });
});
