import { describe, expect, it } from "vitest";
import {
  WA_PARAMETER_NAME,
  waParameterName,
} from "../src/octa/whatsapp/secrets.js";

describe("which WhatsApp secret a copy reads (integrator, 7 Dec)", () => {
  it("GIVEN the main app (no suffix) THEN it reads the shared parameter", () => {
    expect(waParameterName({})).toBe(WA_PARAMETER_NAME);
  });
  it("GIVEN the Ask UAT copy THEN it reads its own parameter, never the live one", () => {
    expect(waParameterName({ ASTER_DEPLOY_SUFFIX: "ask" })).toBe(
      "/aster/stage1/nonclinical/rest-ask/whatsapp",
    );
  });
  it("GIVEN a malformed suffix THEN it falls back to the shared name, as the runtime refuses it anyway", () => {
    expect(waParameterName({ ASTER_DEPLOY_SUFFIX: "Bad/One" })).toBe(
      WA_PARAMETER_NAME,
    );
  });
});
