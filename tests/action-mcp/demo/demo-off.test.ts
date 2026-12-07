/**
 * Demo mode off: the live connector must behave byte for byte as before lane am-demo-mcp. The pinned
 * hash was taken by running this same file on 1dcd669 (before any demo code); it covers the connector's
 * name, instructions, tool list, sign-in page, metadata, the rulebook and real tool answers and SQL.
 * Unit keys come from the code's own catalogue at run time, so no real name is written here.
 */
import { createHash } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { UNITS } from "../../../apps/api/src/octa/units.js";
import type { Principal } from "../../../apps/api/src/action/contracts.js";
import { HOST, harness, loginPageText } from "./harness.js";

// Re-pinned by lane am-wa-push: the only change is tools/list gaining send_staff_message and
// send_patient_message (checked by filtering those two out, which gives the 1dcd669 hash again).
// Re-pinned by lane am-worklist-ui: tools/list gains the `worklist` tool and shorter descriptions on
// list_actions, raise_action, update_action, edit_action, change_setting, action_thread, review_pack,
// list_settings, care_rules, crm_change, crm_transfer, build_audience and journey (tool budget). The
// lane's base dbd5844 still gives the previous hash; nothing else in the transcript changed.
const LIVE_HASH =
  "8322c8b777ca2d89c7efab831486d6549714e333161009b00355854cdc5c3773";

const keys = UNITS.map((u) => u.key);
const principals: Record<string, Principal> = {
  viewer: {
    userId: "viewer",
    role: "unit-head",
    unitKeys: keys.slice(0, 1),
    seesRealPatientIds: false,
    channel: "email",
  },
  ceo: {
    userId: "ceo",
    role: "group-ceo",
    unitKeys: keys,
    seesRealPatientIds: false,
    channel: "email",
  },
};

async function liveTranscript(): Promise<unknown[]> {
  const h = harness(principals);
  const out: unknown[] = [];
  out.push(await loginPageText(h.app));
  out.push(
    (
      await request(h.app)
        .get("/.well-known/oauth-protected-resource")
        .set(HOST)
    ).body,
  );
  for (const user of ["viewer", "ceo"]) {
    const t = await h.token(user);
    out.push(
      (
        await h.rpc(t, {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        })
      ).body,
    );
    out.push(
      (await h.rpc(t, { jsonrpc: "2.0", id: 2, method: "tools/list" })).body,
    );
    for (const topic of ["start", "units", "data", "leads", "kpis"])
      out.push(await h.call(t, "get_context", { topic }));
    out.push(
      await h.call(t, "query_data", {
        question: "visits",
        sql: "SELECT unit_key, COUNT(*) FROM opd_visit GROUP BY 1",
      }),
    );
    out.push(
      await h.call(t, "op_to_ip", {
        units: ["all"],
        from_month: "2026-01",
        to_month: "2026-02",
      }),
    );
    out.push(
      await h.call(t, "kpi_summary", {
        units: ["all"],
        from: "2026-01-01",
        to: "2026-01-31",
      }),
    );
    out.push(await h.call(t, "get_kpis", {}));
    out.push(await h.call(t, "define", { term: "opip" }));
    out.push(await h.call(t, "get_rules", { mode: "command-center" }));
    out.push(await h.call(t, "no_such_tool", {}));
  }
  out.push(h.sql);
  return out;
}

describe("demo mode off: the live connector is unchanged", () => {
  it("answers exactly as before the demo code existed (pinned at 1dcd669)", async () => {
    expect(process.env.CC_DEMO_MODE).toBeUndefined();
    const text = JSON.stringify(await liveTranscript());
    const hash = createHash("sha256").update(text).digest("hex");
    expect(hash).toBe(LIVE_HASH);
  });
});

describe("demo mode off: the switch does nothing", () => {
  it("installs no catalogue and leaves the units as they are", async () => {
    const before = JSON.stringify(UNITS);
    const { installDemoCatalogue, installedDemo } = await import(
      "../../../apps/api/src/demo/install.js"
    );
    const { demoConfig } = await import("../../../apps/api/src/demo/config.js");
    expect(demoConfig({})).toBeNull();
    expect(demoConfig({ CC_DEMO_MODE: "0" })).toBeNull();
    expect(installDemoCatalogue({})).toBeNull();
    expect(installedDemo()).toBeNull();
    expect(JSON.stringify(UNITS)).toBe(before);
  });
});
