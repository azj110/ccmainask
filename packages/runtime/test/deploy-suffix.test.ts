import { afterEach, describe, expect, it, vi } from "vitest";

// deploy-account reads the environment once at import, as Lambda does at cold start.
const load = async (env: Record<string, string | undefined>) => {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return {
    runtime: await import("../src/nonclinical-runtime.js"),
    admission: await import("../src/nonclinical-admission.js"),
    session: await import("../src/nonclinical-session-secret.js"),
  };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("deployment suffix", () => {
  it("keeps the original names when unset", async () => {
    const m = await load({ ASTER_DEPLOY_SUFFIX: undefined });
    expect(m.runtime.REST_NONCLINICAL_TABLES.auth).toBe(
      "aster-stage1-nonclinical-rest-auth",
    );
    expect(m.session.REST_SESSION_PARAMETER_NAME).toBe(
      "/aster/stage1/nonclinical/rest/auth/session-hmac",
    );
    expect(m.admission.REST_ADMISSION_ARN).toBe(
      "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/rest/auth/basic-digests",
    );
  });

  it("renames every table and own parameter for a second copy", async () => {
    const m = await load({ ASTER_DEPLOY_SUFFIX: "ayush" });
    expect(m.runtime.REST_NONCLINICAL_TABLES).toEqual({
      auth: "aster-stage1-nonclinical-rest-auth-ayush",
      governance: "aster-stage1-nonclinical-rest-governance-ayush",
      config: "aster-stage1-nonclinical-rest-config-ayush",
    });
    expect(m.session.REST_SESSION_PARAMETER_NAME).toBe(
      "/aster/stage1/nonclinical/rest-ayush/auth/session-hmac",
    );
    expect(m.admission.REST_ADMISSION_ARN).toBe(
      "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/rest-ayush/auth/basic-digests",
    );
  });

  it("refuses to start with a malformed suffix instead of using the original's data", async () => {
    await expect(load({ ASTER_DEPLOY_SUFFIX: "Ayush!" })).rejects.toThrow(
      /ASTER_DEPLOY_SUFFIX/,
    );
    await expect(load({ ASTER_DEPLOY_SUFFIX: "" })).rejects.toThrow(
      /ASTER_DEPLOY_SUFFIX/,
    );
  });
});
