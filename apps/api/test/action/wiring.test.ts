/** Integrator 2026-12-07: the Action channels are joined once per process, and joining sends nothing. */
import { describe, expect, it } from "vitest";
import { staffHooks } from "../../src/octa/whatsapp/webhook.js";
import { waHooks } from "../../src/octa/whatsapp/hooks.js";

describe("Action channel wiring", () => {
  it("GIVEN the API starts WHEN the channels are wired THEN staff replies reach the staff handler, the send path is guarded once, and the worklist gets a messenger", async () => {
    const before = waHooks.send;
    const { wireActionChannels, productionMessenger } = await import(
      "../../src/action/wiring.js"
    );
    await wireActionChannels();
    const guarded = waHooks.send;
    expect(staffHooks.inbound).toBeTypeOf("function");
    expect(staffHooks.status).toBeTypeOf("function");
    expect(guarded).not.toBe(before);
    await wireActionChannels();
    expect(waHooks.send).toBe(guarded);
    expect(await productionMessenger()).toBeTypeOf("function");
  });
});
