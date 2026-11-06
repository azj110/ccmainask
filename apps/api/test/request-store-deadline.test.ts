import { afterEach, expect, it, vi } from "vitest";
import { withRequestWork } from "@aster/runtime";
import { dynamoDb } from "../src/octa/platform/store.js";
afterEach(() => vi.useRealTimers());
it("aborts an in-flight mutation, blocks the next command and never reports late success", async () => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  let signal: AbortSignal | undefined;
  const send = vi.fn((_command, options) => {
    signal = options?.abortSignal;
    return new Promise((ok) => {
      release = ok;
    });
  });
  const db = dynamoDb({ send } as never);
  const outcomes: string[] = [];
  const promise = withRequestWork(Date.now() + 100, async () => {
    await db.transact([{ table: "fixture", item: { pk: "p", sk: "s" } }]);
    outcomes.push("success");
    await db.get("fixture", "p", "s");
  }).catch(() => outcomes.push("timeout"));
  await vi.advanceTimersByTimeAsync(100);
  await promise;
  release({});
  await vi.advanceTimersByTimeAsync(0);
  expect(outcomes).toEqual(["timeout"]);
  expect(signal?.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
});
