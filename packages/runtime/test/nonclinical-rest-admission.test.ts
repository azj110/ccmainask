import { describe, expect, it } from "vitest";
import type { SSMClient } from "@aws-sdk/client-ssm";
import {
  ADMISSION_ARN,
  REST_ADMISSION_ARN,
  loadAdmissionDigests,
} from "../src/nonclinical-admission.js";

const value = JSON.stringify({
  active: "a".repeat(64),
  previous: "b".repeat(64),
});

describe("REST admission isolation", () => {
  it("requires the REST pinned SecureString and preserves the legacy default", async () => {
    const requests: string[] = [];
    const client = {
      async send(command: { input: { Name: string } }) {
        requests.push(command.input.Name);
        const arn = command.input.Name.split(":1")[0];
        return {
          Parameter: {
            Name:
              arn === REST_ADMISSION_ARN
                ? "/aster/stage1/nonclinical/rest/auth/basic-digests"
                : "/aster/stage1/nonclinical/auth/basic-digests",
            ARN: arn,
            Type: "SecureString",
            Version: 1,
            Value: value,
          },
        };
      },
    } as unknown as Pick<SSMClient, "send">;
    await expect(
      loadAdmissionDigests(client, 1, REST_ADMISSION_ARN),
    ).resolves.toHaveLength(2);
    await expect(loadAdmissionDigests(client, 1)).resolves.toHaveLength(2);
    expect(requests).toEqual([`${REST_ADMISSION_ARN}:1`, `${ADMISSION_ARN}:1`]);
    await expect(loadAdmissionDigests(client, 1, "wrong")).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });
});
