import { describe, expect, it } from "vitest";
import { GetParameterCommand } from "@aws-sdk/client-ssm";
import {
  NONCLINICAL_SESSION_PARAMETER_ARN,
  NONCLINICAL_SESSION_PARAMETER_NAME,
  REST_SESSION_PARAMETER_ARN,
  REST_SESSION_PARAMETER_NAME,
  loadNonclinicalSessionSecret,
} from "../src/nonclinical-session-secret.js";

const validValue = "ab".repeat(32);
const validParameter = {
  Name: NONCLINICAL_SESSION_PARAMETER_NAME,
  Type: "SecureString" as const,
  ARN: NONCLINICAL_SESSION_PARAMETER_ARN,
  Value: validValue,
};

type Response = {
  Parameter?: Partial<Record<"Name" | "Type" | "ARN" | "Value", string>>;
};

class RecordingClient {
  commands: GetParameterCommand[] = [];
  signals: (AbortSignal | undefined)[] = [];
  constructor(private readonly response: () => Promise<Response>) {}
  send(command: GetParameterCommand, options?: { abortSignal?: AbortSignal }) {
    this.commands.push(command);
    this.signals.push(options?.abortSignal);
    return this.response();
  }
}

describe("nonclinical SSM session secret", () => {
  it("loads only the REST SecureString for REST and rejects a legacy response", async () => {
    const client = new RecordingClient(async () => ({
      Parameter: {
        ...validParameter,
        Name: REST_SESSION_PARAMETER_NAME,
        ARN: REST_SESSION_PARAMETER_ARN,
      },
    }));
    await expect(loadNonclinicalSessionSecret(client, {}, true)).resolves.toBe(
      validValue,
    );
    expect(client.commands[0]?.input.Name).toBe(REST_SESSION_PARAMETER_ARN);
    const legacy = new RecordingClient(async () => ({
      Parameter: validParameter,
    }));
    await expect(
      loadNonclinicalSessionSecret(legacy, {}, true),
    ).rejects.toThrow("Nonclinical session secret unavailable");
  });
  it("pins the exact company Stage1 SecureString ARN and rejects personal responses", async () => {
    expect(NONCLINICAL_SESSION_PARAMETER_NAME).toBe(
      "/aster/stage1/nonclinical/auth/session-hmac",
    );
    expect(NONCLINICAL_SESSION_PARAMETER_ARN).toBe(
      "arn:aws:ssm:ap-south-1:417675911859:parameter/aster/stage1/nonclinical/auth/session-hmac",
    );
    const client = new RecordingClient(async () => ({
      Parameter: {
        ...validParameter,
        ARN: "arn:aws:ssm:us-east-1:601277096417:parameter/aster/nonclinical/auth/session-hmac",
      },
    }));
    await expect(loadNonclinicalSessionSecret(client)).rejects.toThrow(
      "Nonclinical session secret unavailable",
    );
  });
  it("decrypts only the fixed parameter and returns its stable 64-character hex encoding", async () => {
    const client = new RecordingClient(async () => ({
      Parameter: validParameter,
    }));
    await expect(loadNonclinicalSessionSecret(client)).resolves.toBe(
      validValue,
    );
    expect(client.commands).toHaveLength(1);
    expect(client.commands[0]).toBeInstanceOf(GetParameterCommand);
    expect(client.commands[0]?.input).toEqual({
      Name: NONCLINICAL_SESSION_PARAMETER_ARN,
      WithDecryption: true,
    });
  });

  it.each([
    ["absent parameter", {}],
    [
      "absent ARN",
      {
        Parameter: {
          Name: NONCLINICAL_SESSION_PARAMETER_NAME,
          Type: "SecureString",
          Value: validValue,
        },
      },
    ],
    ["undefined ARN", { Parameter: { ...validParameter, ARN: undefined } }],
    ["absent name", { Parameter: { ...validParameter, Name: undefined } }],
    ["wrong name", { Parameter: { ...validParameter, Name: "/other" } }],
    ["absent type", { Parameter: { ...validParameter, Type: undefined } }],
    ["plaintext type", { Parameter: { ...validParameter, Type: "String" } }],
    ["absent value", { Parameter: { ...validParameter, Value: undefined } }],
    [
      "short value",
      { Parameter: { ...validParameter, Value: "ab".repeat(31) } },
    ],
    [
      "uppercase value",
      { Parameter: { ...validParameter, Value: "AB".repeat(32) } },
    ],
    [
      "nonhex value",
      { Parameter: { ...validParameter, Value: "zz".repeat(32) } },
    ],
    [
      "wrong ARN",
      {
        Parameter: {
          ...validParameter,
          ARN: "arn:aws:ssm:ap-south-1:417675911859:parameter/other",
        },
      },
    ],
    [
      "same-name parameter in another account",
      {
        Parameter: {
          ...validParameter,
          ARN: "arn:aws:ssm:ap-south-1:111122223333:parameter/aster/stage1/nonclinical/auth/session-hmac",
        },
      },
    ],
    [
      "same-name parameter in another region",
      {
        Parameter: {
          ...validParameter,
          ARN: "arn:aws:ssm:us-east-1:417675911859:parameter/aster/stage1/nonclinical/auth/session-hmac",
        },
      },
    ],
  ])(
    "rejects %s without exposing secret material",
    async (_label, response) => {
      const client = new RecordingClient(async () => response);
      await expect(loadNonclinicalSessionSecret(client)).rejects.toEqual(
        new Error("Nonclinical session secret unavailable"),
      );
    },
  );

  it("binds same-name cross-account reads to the pinned ARN", async () => {
    const client = new RecordingClient(async () => ({
      Parameter: {
        ...validParameter,
        ARN: "arn:aws:ssm:ap-south-1:111122223333:parameter/aster/stage1/nonclinical/auth/session-hmac",
      },
    }));
    await expect(loadNonclinicalSessionSecret(client)).rejects.toEqual(
      new Error("Nonclinical session secret unavailable"),
    );
    expect(client.commands[0]?.input).toEqual({
      Name: NONCLINICAL_SESSION_PARAMETER_ARN,
      WithDecryption: true,
    });
  });

  it("redacts SDK denial and never falls back to environment plaintext", async () => {
    const client = new RecordingClient(async () => {
      throw new Error(`AccessDenied: ${validValue}`);
    });
    const previous = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET = "fallback-plaintext-should-not-be-used";
    try {
      await expect(loadNonclinicalSessionSecret(client)).rejects.toEqual(
        new Error("Nonclinical session secret unavailable"),
      );
      try {
        await loadNonclinicalSessionSecret(client);
      } catch (error) {
        expect(String(error)).not.toContain(validValue);
        expect(String(error)).not.toContain("AccessDenied");
      }
    } finally {
      if (previous === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = previous;
    }
  });

  it("bounds a stalled SDK call and aborts its signal", async () => {
    const client = new RecordingClient(() => new Promise(() => {}));
    await expect(
      loadNonclinicalSessionSecret(client, { timeoutMs: 5 }),
    ).rejects.toThrow("Nonclinical session secret unavailable");
    expect(client.signals[0]?.aborted).toBe(true);
  });

  it.each([0, -1, 5_001, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid timeout %s before contacting SSM",
    async (timeoutMs) => {
      const client = new RecordingClient(async () => ({
        Parameter: validParameter,
      }));
      await expect(
        loadNonclinicalSessionSecret(client, { timeoutMs }),
      ).rejects.toEqual(new Error("Nonclinical session secret unavailable"));
      expect(client.commands).toHaveLength(0);
    },
  );

  it.each([1, 5_000])("permits timeout boundary %s", async (timeoutMs) => {
    const client = new RecordingClient(async () => ({
      Parameter: validParameter,
    }));
    await expect(
      loadNonclinicalSessionSecret(client, { timeoutMs }),
    ).resolves.toBe(validValue);
  });
});
