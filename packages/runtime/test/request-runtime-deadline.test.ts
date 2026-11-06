import { afterEach, expect, it, vi } from "vitest";
import {
  withRequestWork,
  createNonclinicalRuntimeDependencies,
  NONCLINICAL_TABLES,
  loadAdmissionDigests,
  REST_ADMISSION_ARN,
  type NonclinicalRuntimeCommands,
} from "../src/index.js";
import {
  loadNonclinicalSessionSecret,
  NONCLINICAL_SESSION_PARAMETER_ARN,
  NONCLINICAL_SESSION_PARAMETER_NAME,
} from "../src/nonclinical-session-secret.js";
afterEach(() => vi.useRealTimers());
it.each(["admission", "session-secret"])(
  "%s forwards request cancellation to its SDK and never accepts late values",
  async (phase) => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    let release!: (v: unknown) => void;
    const client = {
      send: vi.fn((_cmd, opts) => {
        signal = opts.abortSignal;
        return new Promise((ok) => {
          release = ok;
        });
      }),
    };
    const result = withRequestWork(Date.now() + 100, () =>
      phase === "admission"
        ? loadAdmissionDigests(client as never, 1, REST_ADMISSION_ARN)
        : loadNonclinicalSessionSecret(client),
    ).catch(() => "timeout");
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe("timeout");
    expect(signal.aborted).toBe(true);
    release({});
    await vi.advanceTimersByTimeAsync(0);
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
class Command {
  constructor(readonly input: Record<string, unknown>) {}
}
const commands: NonclinicalRuntimeCommands = {
  dynamo: {
    GetCommand: Command,
    PutCommand: Command,
    UpdateCommand: Command,
    DeleteCommand: Command,
    QueryCommand: Command,
    TransactWriteCommand: Command,
  },
  control: {
    DescribeTableCommand: Command,
    DescribeTimeToLiveCommand: Command,
  },
};
it.each(["session", "mutation"])(
  "runtime %s SDK waits are bounded and cannot start a second command on late success",
  async (phase) => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    let release!: (v: unknown) => void;
    const document = {
      send: vi.fn((_cmd, opts) => {
        signal = opts.abortSignal;
        return new Promise((ok) => {
          release = ok;
        });
      }),
    };
    const runtime = await createNonclinicalRuntimeDependencies({
      env: {
        ASTER_RUNTIME_PROFILE: "nonclinical",
        AWS_REGION: "ap-south-1",
        AWS_ACCOUNT_ID: "417675911859",
        ASTER_AUTH_TABLE_NAME: NONCLINICAL_TABLES.auth,
        ASTER_GOVERNANCE_TABLE_NAME: NONCLINICAL_TABLES.governance,
        ASTER_GOVERNANCE_CONFIG_TABLE_NAME: NONCLINICAL_TABLES.config,
      },
      commands,
      clients: {
        dynamoDocumentClient: document,
        dynamoControlClient: { send: async () => ({}) },
        ssmClient: {
          send: async () => ({
            Parameter: {
              Name: NONCLINICAL_SESSION_PARAMETER_NAME,
              ARN: NONCLINICAL_SESSION_PARAMETER_ARN,
              Type: "SecureString",
              Value: "ab".repeat(32),
            },
          }),
        },
      },
    });
    const outcomes: string[] = [];
    const result = withRequestWork(Date.now() + 100, async () => {
      if (phase === "session")
        await runtime.auth.users.findByUsername("fixture");
      else await runtime.limitActivation("fixture");
      outcomes.push("late success");
      await runtime.limitLogin("fixture", new Date());
    }).catch(() => outcomes.push("timeout"));
    await vi.advanceTimersByTimeAsync(100);
    await result;
    expect(signal.aborted).toBe(true);
    release({});
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes).toEqual(["timeout"]);
    expect(document.send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
