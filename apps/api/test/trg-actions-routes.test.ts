// Lane trg-actions routes: WhatsApp groups and limits (versioned, audited, admin only) and the
// firing log (≤ 31 days). Uses the real app with a test session; nothing is sent.
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deps } from "../src/octa/platform/store.js";
import { act } from "../src/octa/whatsapp/triggers/actions.js";
import { trgHooks } from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import {
  runOf,
  seedStaff,
  stubHooks,
  unitScope,
  verdict,
} from "./trg-actions-fixtures.js";
import { as, freshStore, waApp } from "./wa-harness.js";

const app = waApp(new Set(["admin1"]));
const W = "/api/octa/whatsapp";
const saved = { now: deps.now, db: deps.db };
let mem: ReturnType<typeof freshStore>;
let hooks: ReturnType<typeof stubHooks>;

beforeEach(async () => {
  mem = freshStore();
  await seedStaff();
  hooks = stubHooks();
});
afterEach(() => {
  hooks.restore();
  Object.assign(deps, saved);
});

const audits = (action: string) =>
  mem
    .items(deps.tables.config)
    .filter((i) => i.pk.startsWith("OCTA#AUDIT#") && i.action === action);

describe("trg-actions routes", () => {
  it("installs trgHooks.actions when the routes load", () => {
    expect(trgHooks.actions.act).toBe(act);
  });

  it("is admin only", async () => {
    for (const path of ["/trigger-groups", "/trigger-limits", "/trigger-runs"])
      expect(
        (
          await request(app)
            .get(W + path)
            .set(as("uh_hitech"))
        ).status,
      ).toBe(403);
  });

  it("saves WhatsApp groups of users with versions and an audit of ids and counts", async () => {
    const empty = await request(app)
      .get(W + "/trigger-groups")
      .set(as("admin1"))
      .expect(200);
    expect(empty.body).toEqual({ value: { groups: [] }, version: 0 });
    const value = {
      groups: [{ id: "leaders", name: "Leaders", users: ["ceo", "uh_hitech"] }],
    };
    await request(app)
      .put(W + "/trigger-groups")
      .set(as("admin1"))
      .send({ value, expectedVersion: 0 })
      .expect(200, { value, version: 1 });
    await request(app)
      .put(W + "/trigger-groups")
      .set(as("admin1"))
      .send({ value, expectedVersion: 0 })
      .expect(409);
    await request(app)
      .put(W + "/trigger-groups")
      .set(as("admin1"))
      .send({
        value: { groups: [{ id: "x", name: "X", users: ["nobody"] }] },
        expectedVersion: 1,
      })
      .expect(400);
    await request(app)
      .put(W + "/trigger-groups")
      .set(as("admin1"))
      .send({
        value: {
          groups: [
            { id: "x", name: "X", users: [] },
            { id: "x", name: "Y", users: [] },
          ],
        },
        expectedVersion: 1,
      })
      .expect(400);
    const got = await request(app)
      .get(W + "/trigger-groups")
      .set(as("admin1"))
      .expect(200);
    expect(got.body).toEqual({ value, version: 1 });
    expect(audits("whatsapp.trigger_groups").map((a) => a.detail)).toEqual([
      { version: 1, groups: 1, ids: ["leaders"], members: 2 },
    ]);
    expect(
      mem
        .items(deps.tables.config)
        .some((i) => i.pk === TRG_KEYS.groups && i.sk === "V#0000000001"),
    ).toBe(true);
  });

  it("saves limits with defaults until set, and refuses bad times", async () => {
    const d = await request(app)
      .get(W + "/trigger-limits")
      .set(as("admin1"))
      .expect(200);
    expect(d.body).toEqual({
      value: {
        quietFrom: "21:00",
        quietTo: "08:00",
        dailyCap: 10,
        digestAt: "09:00",
      },
      version: 0,
    });
    await request(app)
      .put(W + "/trigger-limits")
      .set(as("admin1"))
      .send({
        value: {
          quietFrom: "25:00",
          quietTo: "08:00",
          dailyCap: 10,
          digestAt: "09:00",
        },
        expectedVersion: 0,
      })
      .expect(400);
    const value = {
      quietFrom: "22:00",
      quietTo: "07:00",
      dailyCap: 5,
      digestAt: "08:30",
    };
    await request(app)
      .put(W + "/trigger-limits")
      .set(as("admin1"))
      .send({ value, expectedVersion: 0 })
      .expect(200, { value, version: 1 });
    expect(audits("whatsapp.trigger_limits")).toHaveLength(1);
  });

  it("lists runs (≤ 31 days) and shows a run with who was messaged", async () => {
    const t = activeVersion(SAMPLES.quarterFall);
    await act(
      t,
      runOf(t, "run1", "2026-11-30T05:30:00.000Z", [
        verdict(unitScope("hitech", "Hitech City")),
      ]),
      {},
    );
    const list = await request(app)
      .get(W + "/trigger-runs?from=2026-11-30&to=2026-11-30")
      .set(as("admin1"))
      .expect(200);
    expect(list.body.runs).toEqual([
      {
        runId: "run1",
        at: "2026-11-30T05:30:00.000Z",
        triggerId: t.triggerId,
        name: t.name,
        version: 1,
        cause: "data_refreshed",
        fired: 1,
        notChecked: 0,
        messages: 1,
        held: 0,
      },
    ]);
    await request(app)
      .get(W + "/trigger-runs?from=2026-10-01&to=2026-11-30")
      .set(as("admin1"))
      .expect(400);
    await request(app)
      .get(W + "/trigger-runs?verdict=maybe")
      .set(as("admin1"))
      .expect(400);
    const one = await request(app)
      .get(W + "/trigger-runs/run1")
      .set(as("admin1"))
      .expect(200);
    expect(one.body.run.verdicts).toHaveLength(1);
    expect(one.body.messages).toEqual([
      expect.objectContaining({
        userId: "uh_hitech",
        name: "Ravi Kumar",
        channel: "whatsapp",
        status: "sent",
        deliveryId: "d1",
      }),
    ]);
    await request(app)
      .get(W + "/trigger-runs/nope")
      .set(as("admin1"))
      .expect(404);
  });
});
