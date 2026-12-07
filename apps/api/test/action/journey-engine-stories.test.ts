/**
 * Lane am-journey-engine: US-3.3-3.10, 3.12-3.16 and 3.18-3.24 as GIVEN / WHEN / THEN on synthetic data,
 * through the test host's real tools (`journey`, `conversation_history`, `confirm_write`). Every answer, notice
 * and log line is scanned with tests/action-mcp/pii.ts.
 */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { PATIENT_SEND_KEYS } from "../../src/action/journeys/journey-send.js";
import { itemSk, listPk } from "../../src/action/worklist/keys.js";
import {
  ADMIN,
  ANALYST,
  HOUR,
  MARKETING,
  NORTH,
  NORTH_SLM,
  OTHER_SLM,
  SLM_P,
  TEST_IDS,
  UH,
  lead,
  logsOf,
  pid,
  refOf,
  setup,
  spec,
  type Setup,
} from "./journey-engine-fixtures.js";

const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);
/** Sends to the audience proper (a launch's test run keeps walking its own test patients). */
const real = (s: Setup) =>
  s.channel.sent.filter((x) => !TEST_IDS.includes(x.patientId));

type Rec = Record<string, unknown>;
const failures = (r: Rec) =>
  (
    r.validation as {
      failures: { code: string; message: string; step: string | null }[];
    }
  ).failures;

/** A live journey with the default spec; returns the setup and the id. */
async function liveWorld(
  o: Parameters<typeof setup>[0] = {},
): Promise<{ s: Setup; id: string }> {
  const s = setup(o);
  const id = await s.live();
  return { s, id };
}

feature("am-journey-engine: drafting and validation", () => {
  story("US-3.3", "Draft a journey")
    .given("a Unit Head of the north unit", () => setup())
    .when(
      "Claude calls journey op draft with steps, timings, wording and closures",
      async (s) => s.journey(UH, { op: "draft", spec: spec() }),
    )
    .then("a draft is stored and can be shown as a flow", async (r, s) => {
      clean(r);
      expect(r).toMatchObject({ ok: true, status: "draft", version: 1 });
      const flow = r.flow as {
        nodes: { id: string }[];
        edges: { from: string; to: string; kind: string }[];
      };
      expect(flow.nodes.map((n) => n.id)).toContain("remind");
      expect(flow.edges).toContainEqual({
        from: "ask",
        to: "thanks",
        kind: "button",
        label: "yes",
      });
      expect(flow.edges).toContainEqual({
        from: "ask",
        to: "remind",
        kind: "no_reply",
      });
      expect(failures(r)).toEqual([]);
      const j = await s.engine.store.journey(String(r.journeyId));
      expect(j).toMatchObject({
        status: "draft",
        ownerId: UH.userId,
        unitKeys: [NORTH],
      });
    })
    .then("a unit outside the caller's scope is refused", async (_r, s) => {
      const out = await s.call(UH, "journey", {
        op: "draft",
        spec: spec({ unitKeys: ["syn-south"] }),
      });
      expect(out).toMatchObject({
        ok: false,
        error: { reason: "out_of_scope" },
      });
    });

  story("US-3.4", "Validate: every path ends")
    .given(
      "a draft whose 'yes' branch leads to a step that does not exist",
      () => setup(),
    )
    .when("it is validated", async (s) => {
      const sp = spec();
      const ask = sp.steps.find((x) => x.id === "ask")!;
      if (ask.kind === "choice") ask.options[0]!.next = "nowhere";
      sp.steps = sp.steps.filter(
        (x) => x.id !== "thanks" && x.id !== "call" && x.id !== "done",
      );
      const d = await s.journey(UH, { op: "draft", spec: sp });
      return s.journey(UH, { op: "validate", journeyId: d.journeyId });
    })
    .then("validation fails and names the branch", (r) => {
      const f = (r.validation as { ok: boolean }).ok;
      expect(f).toBe(false);
      expect(failures(r)).toContainEqual(
        expect.objectContaining({
          code: "branch_without_closure",
          step: "ask",
          message: expect.stringContaining('choice "ask" option "yes"'),
        }),
      );
    });

  story("US-3.4", "Validate: every path ends")
    .given("a draft whose reminder loops back to the question", () => setup())
    .when("it is validated", async (s) => {
      const sp = spec();
      const w = sp.steps.find((x) => x.id === "wait2")!;
      if (w.kind === "wait") w.next = "hello";
      sp.steps = sp.steps.filter(
        (x) => x.id !== "late" && x.id !== "unreachable",
      );
      return s.journey(UH, { op: "draft", spec: sp });
    })
    .then("validation fails, naming the loop", (r) => {
      expect(failures(r).map((x) => x.code)).toContain("loop");
    });

  story("US-3.5", "Validate: templates")
    .given(
      "a draft whose first message has no template, and whose reminder uses an unapproved one",
      () => setup(),
    )
    .when("it is validated", async (s) => {
      const sp = spec();
      for (const x of sp.steps) {
        if (x.id === "hello" && x.kind === "message") delete x.template;
        if (x.id === "remind" && x.kind === "message")
          x.template = { name: "not_approved_yet", params: [] };
      }
      return s.journey(UH, { op: "draft", spec: sp });
    })
    .then("validation fails and names each step", (r) => {
      expect(failures(r)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "template_required", step: "hello" }),
          expect.objectContaining({
            code: "template_not_approved",
            step: "remind",
          }),
        ]),
      );
    })
    .then(
      "a message reached only by the patient's own tap may be free text",
      (r) => {
        expect(failures(r).some((x) => x.step === "thanks")).toBe(false);
      },
    );

  story("US-3.5", "Validate: templates")
    .given(
      "a draft with a 30-hour wait before a text-only message after the patient's tap",
      () => setup(),
    )
    .when("it is validated", async (s) => {
      const sp = spec();
      sp.steps = sp.steps.map((x) =>
        x.id === "thanks" && x.kind === "message" ? { ...x, next: "pause" } : x,
      );
      sp.steps.push(
        { id: "pause", kind: "wait", hours: 30, next: "later" },
        {
          id: "later",
          kind: "message",
          text: { en: "Checking in from CARE Hospitals." },
          next: "call",
        },
      );
      return s.journey(UH, { op: "draft", spec: sp });
    })
    .then(
      "the message after the wait longer than the reply window needs a template",
      (r) => {
        expect(failures(r)).toContainEqual(
          expect.objectContaining({ code: "template_required", step: "later" }),
        );
      },
    );

  story("US-3.6", "Validate: wording")
    .given("a draft whose text names a procedure and gives advice", () =>
      setup(),
    )
    .when("it is validated", async (s) => {
      const sp = spec();
      for (const x of sp.steps)
        if (x.id === "remind" && x.kind === "message")
          x.text = {
            en: "Your knee replacement is due. You should take your tablets.",
          };
      return s.journey(UH, { op: "draft", spec: sp });
    })
    .then("validation fails and quotes each phrase", (r) => {
      expect(failures(r)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "clinical_wording",
            phrase: "knee replacement",
          }),
          expect.objectContaining({
            code: "medical_advice",
            phrase: "you should take",
          }),
        ]),
      );
    })
    .then(
      "the word lists are settings: a new word is caught once it is set",
      async (_r, s) => {
        s.set("journeys.blocked_clinical_words", "visit");
        const d = await s.journey(UH, { op: "draft", spec: spec() });
        expect(failures(d)).toContainEqual(
          expect.objectContaining({
            code: "clinical_wording",
            phrase: "visit",
          }),
        );
      },
    );
});

feature("am-journey-engine: test, approval and launch", () => {
  story("US-3.7", "Test run")
    .given("a valid draft and two registered test numbers", async () => {
      const s = setup();
      const d = await s.journey(UH, { op: "draft", spec: spec() });
      return { s, id: String(d.journeyId) };
    })
    .when("the owner runs a test and no one replies", async ({ s, id }) => {
      const w = await s.write(UH, { op: "test", journeyId: id });
      s.advance(0.05); // 3 minutes: past the shortened 2-minute wait
      await s.run();
      s.advance(0.05);
      await s.run();
      return w;
    })
    .then(
      "every step goes only to the test numbers, with waits shortened",
      ({ confirmed }, { s }) => {
        expect(confirmed).toMatchObject({ ok: true, result: { enrolled: 2 } });
        const to = new Set(s.channel.sent.map((x) => x.patientId));
        expect([...to].sort()).toEqual(TEST_IDS);
        const steps = s.channel.sent.map(
          (x) => x.content.template?.name ?? "text",
        );
        expect(steps.filter((x) => x === "care_hello")).toHaveLength(2);
        expect(steps.filter((x) => x === "care_reminder")).toHaveLength(2);
        clean(confirmed);
      },
    )
    .then(
      "the version is marked tested, and no SLM task is made for a test",
      async (_r, { s, id }) => {
        expect((await s.engine.current(id))!.v.testedAt).not.toBeNull();
        expect(s.crmCalls).toEqual([]);
      },
    );

  story("US-3.8", "Approval")
    .given("a tested draft and a Marketing Manager", async () => {
      const s = setup();
      const d = await s.journey(UH, { op: "draft", spec: spec() });
      await s.write(UH, { op: "test", journeyId: d.journeyId });
      return { s, id: String(d.journeyId) };
    })
    .when("they confirm consent and approve", ({ s, id }) =>
      s.write(MARKETING, { op: "approve", journeyId: id, consent: true }),
    )
    .then(
      "the preview shows audience size, sample messages, schedule and cost",
      ({ preview }) => {
        clean(preview);
        expect(preview.proposed).toMatchObject({
          audienceSize: 10,
          messaged: 10,
          consentConfirmed: true,
          schedule: [
            { step: "ask", hours: 48 },
            { step: "wait2", hours: 48 },
          ],
          cost: { templatesPerPatientAtMost: 2, rupeesAtMost: 18 },
        });
        expect((preview.proposed as Rec).samples).toContainEqual(
          expect.objectContaining({ step: "hello", template: "care_hello" }),
        );
      },
    )
    .then(
      "the approval is recorded with their identity, the audience size and consent",
      async ({ confirmed }, { s, id }) => {
        expect(confirmed).toMatchObject({ ok: true });
        const j = await s.engine.store.journey(id);
        expect(j!.approval).toMatchObject({
          by: MARKETING.userId,
          audienceSize: 10,
          consentConfirmed: true,
          version: 1,
        });
        expect(s.locked).toContainEqual(
          expect.objectContaining({
            kind: "approval",
            actor: MARKETING.userId,
            ref: `journey:${id}`,
            detail: expect.objectContaining({
              audienceSize: 10,
              consentConfirmed: true,
            }),
          }),
        );
        expect(await s.engine.isApproved(id)).toBe(true);
      },
    )
    .then(
      "a Unit Head cannot approve, and consent must be confirmed",
      async (_r, { s, id }) => {
        expect(
          await s.journey(UH, { op: "approve", journeyId: id, consent: true }),
        ).toMatchObject({
          ok: false,
          code: "role_not_allowed",
        });
        expect(
          await s.journey(MARKETING, { op: "approve", journeyId: id }),
        ).toMatchObject({
          ok: false,
          code: "consent_required",
        });
      },
    )
    .then(
      "an audience above the size per approval is refused",
      async (_r, { s, id }) => {
        s.set("journeys.max_audience_per_approval", 10);
        s.setLeads(Array.from({ length: 11 }, (_, i) => lead(i + 1)));
        expect(
          await s.journey(MARKETING, {
            op: "approve",
            journeyId: id,
            consent: true,
          }),
        ).toMatchObject({
          ok: false,
          code: "audience_too_large",
        });
      },
    );

  story("US-3.8", "Approval")
    .given("a draft with no test run (test first is on)", async () => {
      const s = setup();
      const d = await s.journey(UH, { op: "draft", spec: spec() });
      return { s, id: String(d.journeyId) };
    })
    .when("marketing tries to approve", ({ s, id }) =>
      s.journey(MARKETING, { op: "approve", journeyId: id, consent: true }),
    )
    .then("it is refused until a test has run", (r) => {
      expect(r).toMatchObject({ ok: false, code: "test_first" });
    });

  story("US-3.9", "No approval, no launch")
    .given("a tested draft without an approval", async () => {
      const s = setup();
      const d = await s.journey(UH, { op: "draft", spec: spec() });
      await s.write(UH, { op: "test", journeyId: d.journeyId });
      return { s, id: String(d.journeyId) };
    })
    .when(
      "the owner and a process admin try to launch it",
      async ({ s, id }) => [
        await s.journey(UH, { op: "launch", journeyId: id }),
        await s.journey(ADMIN, { op: "launch", journeyId: id }),
      ],
    )
    .then("the launch is refused", (rs, { s }) => {
      for (const r of rs)
        expect(r).toMatchObject({ ok: false, code: "not_approved" });
      expect(
        s.channel.sent.filter((x) => !TEST_IDS.includes(x.patientId)),
      ).toEqual([]);
    });

  story("US-3.9", "No approval, no launch")
    .given("an approved journey whose wording is then edited", async () => {
      const s = setup();
      const d = await s.journey(UH, { op: "draft", spec: spec() });
      const id = String(d.journeyId);
      await s.write(UH, { op: "test", journeyId: id });
      await s.write(MARKETING, { op: "approve", journeyId: id, consent: true });
      const sp = spec();
      for (const x of sp.steps)
        if (x.id === "remind" && x.kind === "message")
          x.text = { en: "A second reminder from CARE Hospitals." };
      await s.write(UH, { op: "edit", journeyId: id, spec: sp });
      return { s, id };
    })
    .when("the owner tries to launch it", ({ s, id }) =>
      s.journey(UH, { op: "launch", journeyId: id }),
    )
    .then(
      "the launch is refused: the approval is not current",
      (r, { s, id }) => {
        expect(r).toMatchObject({ ok: false, code: "not_approved" });
        return s.engine.isApproved(id).then((x) => expect(x).toBe(false));
      },
    );
});

feature("am-journey-engine: running a journey", () => {
  story("US-3.10", "Template or free text")
    .given("a live journey", () => liveWorld())
    .when(
      "the runner sends the opening, one patient taps yes, and another never replies",
      async ({ s, id }) => {
        await s.run();
        await s.engine.onInbound({ patientId: pid(1), buttonId: "yes" });
        s.advance(49);
        await s.run();
        return { s, id };
      },
    )
    .then("the step due inside the reply window goes as free text", ({ s }) => {
      const thanks = s
        .sentTo(pid(1))
        .find((x) => x.content.text?.startsWith("Thank you"));
      expect(thanks).toBeDefined();
      expect(thanks!.content.template).toBeUndefined();
    })
    .then("the step due outside it goes as its template", ({ s }) => {
      const r = s.sentTo(pid(2));
      expect(r.map((x) => x.content.template?.name)).toEqual([
        "care_hello",
        "care_reminder",
      ]);
      expect(r.every((x) => x.content.text === undefined)).toBe(true);
    });

  story("US-3.12", "Reply choice")
    .given(
      "a live journey whose patients have the opening message",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        return w;
      },
    )
    .when("a patient taps 'no'", ({ s }) =>
      s.engine.onInbound({ patientId: pid(3), buttonId: "no" }),
    )
    .then(
      "they move to that choice's next step and the choice is recorded",
      async (r, { s, id }) => {
        expect(r).toMatchObject({ handled: true, outcome: "choice" });
        const e = await s.enrolment(id, pid(3));
        expect(e).toMatchObject({ closure: "declined", lastChoice: "no" });
        const log = await s.engine.conversation(refOf(pid(3)));
        expect(log).toContainEqual(
          expect.objectContaining({
            direction: "in",
            kind: "button",
            choice: "no",
            step: "ask",
          }),
        );
      },
    );

  story("US-3.13", "No-reply rule")
    .given(
      "a live journey whose patients had the opening and never replied",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        return w;
      },
    )
    .when("the wait ends, and then the reminder's wait ends", async ({ s }) => {
      s.advance(49);
      await s.run();
      const afterFirst = s.sentTo(pid(4)).length;
      s.advance(49);
      await s.run();
      return { afterFirst };
    })
    .then(
      "the reminder goes, then the hand-off, then the closure",
      async ({ afterFirst }, { s, id }) => {
        expect(afterFirst).toBe(2);
        const e = await s.enrolment(id, pid(4));
        expect(e).toMatchObject({ closure: "unreachable" });
        const hs = await s.engine.store.handOffs(id);
        expect(hs.filter((h) => h.ref === refOf(pid(4)))).toHaveLength(1);
      },
    );

  story("US-3.14", "Free-text reply")
    .given(
      "a live journey whose patients have the opening message",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        return w;
      },
    )
    .when(
      "patients write a cost question, a refusal, a clinical worry and something unclear",
      async ({ s }) => [
        await s.engine.onInbound({
          patientId: pid(1),
          text: "How much will it cost?",
        }),
        await s.engine.onInbound({
          patientId: pid(2),
          text: "Not interested, thanks",
        }),
        await s.engine.onInbound({
          patientId: pid(3),
          text: "I have fever since yesterday",
        }),
        await s.engine.onInbound({ patientId: pid(4), text: "Who is this?" }),
        await s.engine.onInbound({
          patientId: pid(5),
          text: "Already done at another hospital",
        }),
      ],
    )
    .then("each is sorted into its kind", (rs) => {
      expect(rs.map((r) => (r as { outcome: string }).outcome)).toEqual([
        "cost_question",
        "stop",
        "clinical",
        "other",
        "already_treated",
      ]);
    })
    .then(
      "unclear and clinical replies go to a person with the fixed holding line",
      async (_rs, { s, id }) => {
        for (const n of [1, 3, 4]) {
          const texts = s.sentTo(pid(n)).map((x) => x.content.text);
          expect(texts).toContain(
            "Thank you for your message. A member of our team will call you soon.",
          );
          expect(await s.enrolment(id, pid(n))).toMatchObject({
            closure: "handed_off",
          });
        }
        expect(await s.enrolment(id, pid(2))).toMatchObject({
          closure: "declined",
        });
        expect(await s.enrolment(id, pid(5))).toMatchObject({
          closure: "already_treated",
        });
        expect(s.sentTo(pid(2)).map((x) => x.content.text)).not.toContain(
          "Thank you for your message. A member of our team will call you soon.",
        );
      },
    );

  story("US-3.15", "Emergency wording")
    .given(
      "a live journey whose patient has the opening message, and a unit emergency number",
      async () => {
        const w = await liveWorld();
        w.s.set("journeys.emergency_number", "108");
        await w.s.run();
        return w;
      },
    )
    .when("the patient writes words that suggest an emergency", ({ s }) =>
      s.engine.onInbound({
        patientId: pid(6),
        text: "Severe chest pain right now",
      }),
    )
    .then(
      "the patient is sent the hospital's number at once and an urgent hand-off is raised",
      async (r, { s, id }) => {
        expect(r).toMatchObject({ outcome: "emergency" });
        expect(s.sentTo(pid(6)).at(-1)!.content.text).toBe(
          "If this is an emergency, please call 108 now.",
        );
        const h = (await s.engine.store.handOffs(id)).find(
          (x) => x.ref === refOf(pid(6)),
        );
        expect(h).toMatchObject({ urgent: true, reason: "emergency" });
        expect(h!.worklistItemId).not.toBeNull();
      },
    );

  story("US-3.16", "Hand-off")
    .given("a live journey whose patient taps yes", async () => {
      const w = await liveWorld();
      await w.s.run();
      await w.s.engine.onInbound({ patientId: pid(7), text: "hello there" });
      return w;
    })
    .when(
      "the hand-off step runs for another patient who taps yes",
      async ({ s }) =>
        logsOf(() =>
          s.engine.onInbound({ patientId: pid(8), buttonId: "yes" }),
        ),
    )
    .then(
      "a worklist item is made for the lead's SLM with the conversation so far, and no phone",
      async ({ lines }, { s, id }) => {
        const h = (await s.engine.store.handOffs(id)).find(
          (x) => x.ref === refOf(pid(8)),
        )!;
        expect(h.slmId).toBe(NORTH_SLM.userId);
        const row = await s.f.db.get(
          s.f.table,
          listPk(NORTH_SLM.userId),
          itemSk(
            h.worklistItemId!.split("~")[1]!,
            Number(h.worklistItemId!.split("~")[2]),
          ),
        );
        expect(row).toMatchObject({
          entity: "worklist_item",
          item: {
            slmId: NORTH_SLM.userId,
            unitKey: NORTH,
            status: "queued",
            crmLeadId: "LD-00008",
          },
        });
        expect(String(row!.conversation)).toContain("tapped yes");
        clean(row!.conversation);
        clean(lines);
      },
    )
    .then(
      "the CRM call task goes through the automatic writes, allowed for an approved journey",
      ({ lines }, { s, id }) => {
        void lines;
        const call = s.crmCalls.find((c) => c.crmLeadId === "LD-00008");
        expect(call).toMatchObject({
          type: "create_call_task",
          requester: { kind: "automatic", source: "journey", ref: id },
          fields: { toSlm: NORTH_SLM.userId },
        });
      },
    )
    .then(
      "the SLM is told, with the lead and no patient detail",
      ({ lines }, { s }) => {
        void lines;
        const n = s.notices.find(
          (x) =>
            x.kind === "worklist" &&
            x.toUserId === NORTH_SLM.userId &&
            x.summary.includes("LD-00008"),
        );
        expect(n).toBeDefined();
        expect(n!.summary).toContain("LD-00008");
        clean(n);
      },
    );
});

feature("am-journey-engine: limits, closure and changes", () => {
  story("US-3.18", "Caps and quiet hours")
    .given("a live journey at 22:00 IST", async () => {
      const s = setup();
      s.at("2026-12-07", "22:00");
      const id = await s.live();
      return { s, id };
    })
    .when(
      "the runner fires during quiet hours, and again after they end",
      async ({ s, id }) => {
        await s.run();
        const during = s.channel.sent.length;
        const e = await s.enrolment(id, pid(1));
        s.at("2026-12-08", "09:01");
        await s.run();
        return { during, dueAt: e!.dueAt, after: s.sentTo(pid(1)).length };
      },
    )
    .then("the step waits until quiet hours end, and is not dropped", (r) => {
      expect(r.during).toBe(0);
      expect(r.dueAt).toBe("2026-12-08T03:30:00.000Z");
      expect(r.after).toBe(1);
    });

  story("US-3.18", "Caps and quiet hours")
    .given(
      "a patient who already had a journey's template today (cap one a day)",
      async () => {
        const s = setup({
          leads: [lead(1)],
          settings: { "journeys.exclude_live_journey": "off" },
        });
        const first = await s.live();
        await s.run();
        const had = s.sentTo(pid(1)).length;
        const second = await s.live(spec({ name: "Second journey" }));
        return { s, first, second, had };
      },
    )
    .when("the second journey's opening is due", async ({ s, second }) => {
      await s.run();
      return s.enrolment(second, pid(1));
    })
    .then("it waits for the next day", (e, { s, had }) => {
      expect(had).toBe(1);
      expect(s.sentTo(pid(1))).toHaveLength(0); // nothing since the second launch
      expect(e!.dueAt).toBe("2026-12-08T03:30:00.000Z");
    });

  story("US-3.19", "Closure for everyone")
    .given(
      "a live journey with one patient whose next step was lost",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        const e = (await w.s.enrolment(w.id, pid(2)))!;
        await w.s.engine.store.saveEnrolment(e, { ...e, dueAt: null });
        return w;
      },
    )
    .when("the daily stuck check runs", ({ s }) => s.engine.runDaily())
    .then(
      "the patient is listed for the owner and the count is on the journey page",
      async (r, { s, id }) => {
        expect(r.stuck[id]).toBe(1);
        expect(s.notices).toContainEqual(
          expect.objectContaining({ kind: "alarm", toUserId: UH.userId }),
        );
        const st = await s.journey(UH, { op: "status", journeyId: id });
        expect((st.journey as Rec).stuck).toEqual({
          day: "2026-12-07",
          count: 1,
        });
        clean(st);
      },
    );

  story("US-3.20", "Converted patients leave")
    .given(
      "a live journey, and a complete data day showing one patient admitted",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        w.s.setLeads(
          Array.from({ length: 10 }, (_, i) =>
            lead(i + 1, i === 0 ? { outcome: "Converted" } : {}),
          ),
        );
        return w;
      },
    )
    .when("the daily pass runs and the wait ends", async ({ s }) => {
      const r = await s.engine.runDaily();
      s.advance(49);
      await s.run();
      return r;
    })
    .then(
      "they are closed as admitted and receive nothing further",
      async (r, { s, id }) => {
        expect(r.converted).toBe(1);
        expect(await s.enrolment(id, pid(1))).toMatchObject({
          closure: "admitted",
          converted: "admitted",
        });
        expect(s.sentTo(pid(1))).toHaveLength(1);
        expect(s.sentTo(pid(2))).toHaveLength(2);
      },
    );

  story("US-3.20", "Converted patients leave")
    .given("a live journey where the data day is not complete", async () => {
      const w = await liveWorld({ completeUnits: [] });
      await w.s.run();
      w.s.setLeads([lead(1, { outcome: "Converted" })]);
      return w;
    })
    .when("the daily pass runs", ({ s }) => s.engine.runDaily())
    .then("nobody is closed on an incomplete day", async (r, { s, id }) => {
      expect(r.converted).toBe(0);
      expect(await s.enrolment(id, pid(1))).toMatchObject({ closure: null });
    });

  story("US-3.21", "Pause, edit, stop")
    .given("a live journey whose patients had the opening", async () => {
      const w = await liveWorld();
      await w.s.run();
      return w;
    })
    .when("the owner pauses it and the waits end", async ({ s, id }) => {
      const r = await s.write(UH, { op: "pause", journeyId: id });
      const before = real(s).length;
      s.advance(49);
      await s.run();
      return { r, before, after: real(s).length };
    })
    .then("sends stop at once", async ({ r, before, after }, { s, id }) => {
      expect(r.confirmed).toMatchObject({
        ok: true,
        result: { status: "paused" },
      });
      expect(after).toBe(before);
      expect((await s.engine.store.journey(id))!.status).toBe("paused");
      expect(s.locked).toContainEqual(
        expect.objectContaining({
          ref: `journey:${id}`,
          detail: expect.objectContaining({ op: "paused" }),
        }),
      );
    })
    .then("resuming sends what was due, once", async (_r, { s, id }) => {
      await s.write(UH, { op: "resume", journeyId: id });
      await s.run();
      await s.run();
      expect(s.sentTo(pid(1)).map((x) => x.content.template?.name)).toEqual([
        "care_hello",
        "care_reminder",
      ]);
    });

  story("US-3.21", "Pause, edit, stop")
    .given(
      "a live journey where one patient already had the reminder",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        const e = (await w.s.enrolment(w.id, pid(1)))!;
        // pid(1) is past the reminder; everyone else is still waiting at the question.
        await w.s.engine.store.saveEnrolment(e, {
          ...e,
          stepId: "wait2",
          visited: [...e.visited, "ask", "remind"],
        });
        return w;
      },
    )
    .when("the owner edits the reminder's timing", async ({ s, id }) => {
      const sp = spec();
      for (const x of sp.steps)
        if (x.id === "wait2" && x.kind === "wait") x.hours = 24;
      return s.write(UH, { op: "edit", journeyId: id, spec: sp });
    })
    .then(
      "a new version applies only to patients who have not reached the step",
      async ({ preview, confirmed }, { s, id }) => {
        expect(preview.proposed).toMatchObject({
          version: 2,
          changed: ["wait2"],
          needsApproval: false,
        });
        expect(confirmed).toMatchObject({
          ok: true,
          result: { version: 2, moved: 9, kept: 1 },
        });
        expect((await s.enrolment(id, pid(1)))!.version).toBe(1);
        expect((await s.enrolment(id, pid(2)))!.version).toBe(2);
        expect((await s.engine.store.journey(id))!.status).toBe("live");
      },
    );

  story("US-3.21", "Pause, edit, stop")
    .given("a live journey", async () => {
      const w = await liveWorld();
      await w.s.run();
      return w;
    })
    .when("the owner stops it", ({ s, id }) =>
      s.write(UH, { op: "stop", journeyId: id }),
    )
    .then(
      "every patient is closed as stopped",
      async ({ confirmed }, { s, id }) => {
        expect(confirmed).toMatchObject({
          ok: true,
          result: { status: "stopped", closed: 10 },
        });
        const es = await s.engine.store.enrolments(id);
        expect(es.every((e) => e.closure === "stopped")).toBe(true);
        s.advance(49);
        const before = real(s).length;
        await s.run();
        expect(real(s).length).toBe(before);
      },
    )
    .then(
      "someone who is not the owner, approver or a process admin cannot stop it",
      async (_r, { s, id }) => {
        expect(
          await s.journey(PRINCIPALS_OTHER_UH, { op: "pause", journeyId: id }),
        ).toMatchObject({
          ok: false,
          code: "not_owner",
        });
      },
    );

  story("US-3.22", "Auto-pause")
    .given("a live journey whose sends fail", () =>
      liveWorld({
        settings: { "journeys.auto_pause_min_sends": 5 },
        channel: (r) =>
          r.content.template?.name === "care_hello" &&
          !TEST_IDS.includes(r.patientId)
            ? { status: "failed", reasonCode: "meta_131026" }
            : { status: "sent", messageId: `m-${r.requestKey}` },
      }),
    )
    .when("the runner sends the opening", ({ s }) => s.run())
    .then(
      "it is paused and the owner and approver are told",
      async (r, { s, id }) => {
        expect(r.paused).toEqual([id]);
        const j = await s.engine.store.journey(id);
        expect(j).toMatchObject({
          status: "paused",
          pausedFor: "auto_failure",
        });
        const to = s.notices
          .filter((n) => n.kind === "alarm")
          .map((n) => n.toUserId)
          .sort();
        expect(to).toEqual([MARKETING.userId, UH.userId].sort());
        expect(s.locked).toContainEqual(
          expect.objectContaining({
            actor: "system:journeys",
            detail: expect.objectContaining({
              op: "paused",
              reason: "auto_failure",
            }),
          }),
        );
      },
    );

  story("US-3.22", "Auto-pause")
    .given("a live journey where patients opt out", async () => {
      const w = await liveWorld({
        settings: { "journeys.auto_pause_min_sends": 5 },
      });
      await w.s.run();
      return w;
    })
    .when("two of ten reply STOP and the runner runs", async ({ s }) => {
      await s.engine.onInbound({ patientId: pid(1), text: "STOP" });
      await s.engine.onInbound({ patientId: pid(2), text: "stop" });
      return s.run();
    })
    .then(
      "the opt-out rate passes its threshold and the journey pauses",
      async (r, { s, id }) => {
        expect(r.paused).toEqual([id]);
        expect((await s.engine.store.journey(id))!.pausedFor).toBe(
          "auto_opt_out",
        );
      },
    );

  story("US-3.23", "Holdout and results")
    .given("a journey launched with half the audience held out", async () => {
      const leads = Array.from({ length: 40 }, (_, i) => lead(i + 1));
      const w = await liveWorld({
        leads,
        settings: { "journeys.holdout_pct": 50 },
      });
      await w.s.run();
      await w.s.engine.onInbound({ patientId: pid(1), buttonId: "yes" });
      w.s.setLeads(
        leads.map((l, i) => (i < 6 ? { ...l, outcome: "Converted" } : l)),
      );
      await w.s.engine.runDaily();
      return w;
    })
    .when("results are requested", ({ s, id }) =>
      s.journey(UH, { op: "results", journeyId: id }),
    )
    .then(
      "replies, bookings and admissions are reported for the messaged group and the holdout",
      async (r, { s, id }) => {
        clean(r);
        const m = r.messaged as Rec;
        const h = r.holdout as Rec;
        expect(Number(m.patients) + Number(h.patients)).toBe(40);
        expect(Number(m.patients)).toBeGreaterThan(0);
        expect(Number(h.patients)).toBeGreaterThan(0);
        expect(Number(m.admitted) + Number(h.admitted)).toBe(6);
        expect(h.replied).toBe(0);
        expect(h.messaged).toBe(0);
        const holdouts = (await s.engine.store.enrolments(id)).filter(
          (e) => e.group === "holdout",
        );
        expect(holdouts.every((e) => s.sentTo(e.patientId).length === 0)).toBe(
          true,
        );
        expect(r).toHaveProperty("admittedPctDifference");
      },
    );

  story("US-3.24", "Conversation log")
    .given(
      "a patient who had the opening, tapped yes and then opted out",
      async () => {
        const w = await liveWorld();
        await w.s.run();
        await w.s.engine.onInbound({ patientId: pid(1), buttonId: "yes" });
        await w.s.engine.onInbound({ patientId: pid(1), text: "STOP" });
        return w;
      },
    )
    .when("the Unit Head calls conversation_history", ({ s }) =>
      s.call(UH, "conversation_history", { patientRef: refOf(pid(1)) }),
    )
    .then(
      "every message in both directions comes with step, number, status, choice and opt-out, and no phone",
      (out) => {
        expect(out.ok).toBe(true);
        const r = (out as { result: Rec }).result;
        clean(r);
        const msgs = r.messages as Rec[];
        expect(msgs).toContainEqual(
          expect.objectContaining({
            direction: "out",
            kind: "template",
            step: "hello",
            status: "sent",
            number: "patient",
          }),
        );
        expect(msgs).toContainEqual(
          expect.objectContaining({ direction: "in", choice: "yes" }),
        );
        expect(msgs).toContainEqual(
          expect.objectContaining({
            direction: "out",
            kind: "text",
            step: "thanks",
          }),
        );
        expect(msgs).toContainEqual(
          expect.objectContaining({ direction: "in", optOut: "opt_out" }),
        );
      },
    )
    .then(
      "an SLM sees it only for a patient handed to them; an analyst sees it",
      async (_o, { s }) => {
        const ref = refOf(pid(1));
        expect(
          (await s.call(SLM_P, "conversation_history", { patientRef: ref })).ok,
        ).toBe(true);
        const other = await s.call(OTHER_SLM, "conversation_history", {
          patientRef: ref,
        });
        expect((other as { result: Rec }).result).toMatchObject({
          ok: false,
          code: "not_your_lead",
        });
        expect(
          (await s.call(ANALYST, "conversation_history", { patientRef: ref }))
            .ok,
        ).toBe(true);
      },
    );
});

feature("am-journey-engine: guarantees", () => {
  story("US-3.17", "Opt-out")
    .given("a patient in two live journeys", async () => {
      const s = setup({
        leads: [lead(1), lead(2)],
        settings: { "journeys.exclude_live_journey": "off" },
      });
      const a = await s.live();
      const b = await s.live(spec({ name: "Second journey" }));
      await s.run();
      return { s, a, b };
    })
    .when("they reply STOP, and every wait ends", async ({ s }) => {
      const r = await s.engine.onInbound({ patientId: pid(1), text: "STOP" });
      const before = s
        .sentTo(pid(1))
        .filter((x) => !x.content.text?.startsWith("You will not")).length;
      s.advance(24 * 6);
      await s.run();
      await s.run();
      return { r, before };
    })
    .then(
      "they leave every journey and are never messaged again",
      async ({ r, before }, { s, a, b }) => {
        expect(r).toMatchObject({ handled: true, outcome: "opt_out" });
        expect((await s.enrolment(a, pid(1)))!.closure).toBe("opted_out");
        expect((await s.enrolment(b, pid(1)))!.closure).toBe("opted_out");
        const after = s
          .sentTo(pid(1))
          .filter((x) => !x.content.text?.startsWith("You will not")).length;
        expect(after).toBe(before);
      },
    );

  story("US-3.11", "Phone numbers stay out")
    .given("a live journey", () => liveWorld())
    .when("the runner sends and the status page is read", async ({ s, id }) => {
      const run = await logsOf(() => s.run());
      const st = await s.journey(UH, { op: "status", journeyId: id });
      return { lines: run.lines, st };
    })
    .then(
      "the channel gets a patient ID and content only, and no answer or log line carries an ID",
      ({ lines, st }, { s }) => {
        for (const r of s.channel.sent)
          expect(Object.keys(r).sort()).toEqual([
            "content",
            "patientId",
            "requestKey",
          ]);
        clean(lines);
        clean(st);
        clean(s.logs);
        clean(s.notices);
        clean(s.locked);
      },
    );

  story("US-3.21", "A step never sends twice")
    .given("a live journey", () => liveWorld())
    .when("two runner passes overlap and a retry repeats", async ({ s }) => {
      await Promise.all([s.run(), s.run()]);
      await s.run();
      return s.channel.sent.length;
    })
    .then("each patient has the opening once", (n) => {
      expect(n).toBe(10);
    });

  story("US-3.26", "Messaging limit")
    .given(
      "a live journey whose patient share is 5 new conversations a day",
      () =>
        liveWorld({
          settings: {
            "journeys.patient_share_pct": 1,
            "staff_wa.daily_limit": 500,
          },
        }),
    )
    .when("the runner runs on three days", async ({ s }) => {
      const perDay: number[] = [];
      const hellos = () =>
        real(s).filter((x) => x.content.template?.name === "care_hello").length;
      let seen = 0;
      for (const day of ["2026-12-07", "2026-12-08", "2026-12-09"]) {
        if (day !== "2026-12-07") s.at(day, "10:00");
        await s.run();
        await s.run();
        perDay.push(hellos() - seen);
        seen = hellos();
      }
      return { perDay, queuedAfterDayOne: perDay[0]! < 10 };
    })
    .then(
      "past the share the rest wait for the next day, and every opening still goes once",
      async (r, { s }) => {
        expect(r.queuedAfterDayOne).toBe(true);
        for (const n of r.perDay) expect(n).toBeLessThanOrEqual(5);
        for (let n = 1; n <= 10; n++)
          expect(
            s
              .sentTo(pid(n))
              .filter((x) => x.content.template?.name === "care_hello"),
          ).toHaveLength(1);
        const q = await s.f.db.query(s.f.table, PATIENT_SEND_KEYS.queue);
        expect(
          q.items.filter((x) => JSON.stringify(x).includes("care_hello")),
        ).toEqual([]);
      },
    );
});

const PRINCIPALS_OTHER_UH = { ...UH, userId: "u-uh-north-2" };
void HOUR;
