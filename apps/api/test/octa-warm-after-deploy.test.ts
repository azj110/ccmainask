import { describe, expect, it, vi } from "vitest";
import {
  createScheduledEntry,
  isDeployEvent,
} from "../src/octa/platform/scheduled-entry.js";

const runWarm = vi.fn(async () => ({ job: "warm" }));
vi.mock("../src/octa/data/figure-warm.js", () => ({ runWarm }));

const deploy = (
  RequestType: string,
  ResponseURL = "https://cloudformation-custom-resource-response-apsouth1.s3.ap-south-1.amazonaws.com/x?sig=1",
) => ({
  RequestType,
  ResponseURL,
  StackId: "arn:aws:cloudformation:ap-south-1:000000000000:stack/s/1",
  RequestId: "req-1",
  LogicalResourceId: "WarmAfterDeploy",
  ResourceType: "Custom::OctaWarmAfterDeploy",
});

describe("first load after every deploy", () => {
  it("answers CloudFormation first, then warms the figure cache", async () => {
    const order: string[] = [];
    const send = vi.fn(async () => {
      order.push("answered");
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    runWarm.mockImplementationOnce(async () => {
      order.push("warmed");
      return { job: "warm" };
    });
    const entry = createScheduledEntry(
      { ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "t" },
      send,
    );
    await entry(deploy("Update"));
    expect(order).toEqual(["answered", "warmed"]);
    const [url, init] = (send as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]!;
    expect(String(url)).toContain("amazonaws.com");
    expect(JSON.parse(String(init.body))).toMatchObject({
      Status: "SUCCESS",
      RequestId: "req-1",
      LogicalResourceId: "WarmAfterDeploy",
    });
  });
  it("only answers a stack delete", async () => {
    runWarm.mockClear();
    const send = vi.fn(
      async () => new Response(null, { status: 200 }),
    ) as unknown as typeof fetch;
    await createScheduledEntry(
      { ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "t" },
      send,
    )(deploy("Delete"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(runWarm).not.toHaveBeenCalled();
  });
  it("refuses a response address outside AWS", () => {
    expect(isDeployEvent(deploy("Create", "https://example.com/x"))).toBe(
      false,
    );
    expect(isDeployEvent(deploy("Create", "http://s3.amazonaws.com/x"))).toBe(
      false,
    );
    expect(isDeployEvent(deploy("Create"))).toBe(true);
  });
});
