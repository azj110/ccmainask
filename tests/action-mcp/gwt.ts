/**
 * GIVEN / WHEN / THEN for Action MCP acceptance tests (lane am-factory, US-0.13).
 *
 * Copy the PRD line straight in:
 *
 *   story("US-0.4", "Feed completeness")
 *     .given("the morning refresh has run", () => newHost())
 *     .when("a unit's feed for the previous day is missing", (host) => host.callTool(...))
 *     .then("data_status marks that unit and day incomplete", (outcome) => { expect(...) });
 *
 * Each `.then` registers one vitest test named
 * `US-0.4 Feed completeness › GIVEN … WHEN … THEN …`, and runs GIVEN and WHEN afresh, so tests never
 * share state. `.todo()` lists a story that is not built yet without failing the run.
 */
import { describe, it } from "vitest";

type Awaitable<T> = T | Promise<T>;

export interface Given<C> {
  when<R>(text: string, act: (ctx: C) => Awaitable<R>): When<C, R>;
}
export interface When<C, R> {
  then(text: string, check: (result: R, ctx: C) => Awaitable<void>): When<C, R>;
}
export interface Story {
  given<C>(text: string, arrange: () => Awaitable<C>): Given<C>;
  /** A story with no test yet: shows as todo, never as passed. */
  todo(note?: string): void;
}

/** Test name for a story line; exported so reports can match tests to story IDs. */
export function storyTestName(
  id: string,
  title: string,
  given: string,
  when: string,
  then: string,
): string {
  return `${id} ${title} › GIVEN ${given} WHEN ${when} THEN ${then}`;
}

export function story(id: string, title: string): Story {
  if (!/^(US|F|W)-?\d+(\.\d+)*$/.test(id))
    throw new Error(`Story id must look like US-1.5, got ${id}`);
  return {
    given<C>(givenText: string, arrange: () => Awaitable<C>): Given<C> {
      return {
        when<R>(whenText: string, act: (ctx: C) => Awaitable<R>): When<C, R> {
          const chain: When<C, R> = {
            then(thenText, check) {
              it(
                storyTestName(id, title, givenText, whenText, thenText),
                async () => {
                  const ctx = await arrange();
                  const result = await act(ctx);
                  await check(result, ctx);
                },
              );
              return chain;
            },
          };
          return chain;
        },
      };
    },
    todo(note?: string) {
      it.todo(`${id} ${title}${note ? ` (${note})` : ""}`);
    },
  };
}

/** Group a lane's stories under one heading in the test report. */
export function feature(name: string, body: () => void): void {
  describe(name, body);
}
