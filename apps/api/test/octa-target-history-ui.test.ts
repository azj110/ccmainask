import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const runtime = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);
const app = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);

it("shows safe paginated target history after save/reload, errors, and revoked Settings denial", async () => {
  type Node = {
    tag: string;
    textContent: string;
    disabled: boolean;
    isConnected: boolean;
    children: Node[];
    onclick?: () => Promise<void>;
    append(...n: Node[]): void;
    prepend(...n: Node[]): void;
    replaceChildren(...n: Node[]): void;
    querySelector(s: string): Node | undefined;
    setAttribute(s: string, v: string): void;
    remove(): void;
    style: object;
  };
  const make = (tag: string): Node => ({
    tag,
    textContent: "",
    disabled: false,
    isConnected: true,
    children: [],
    style: {},
    append(...n) {
      this.children.push(...n);
    },
    prepend(...n) {
      this.children.unshift(...n);
    },
    replaceChildren(...n) {
      this.children = n;
    },
    querySelector(s) {
      return this.children.find((n) =>
        s === "button"
          ? n.tag === "button"
          : s === "ol"
            ? n.tag === "ol"
            : n.tag === "p",
      );
    },
    setAttribute() {},
    remove() {
      this.isConnected = false;
    },
  });
  const root = make("div"),
    status = make("p"),
    page = make("div");
  root.append(status);
  const calls: string[] = [];
  let error = false;
  const fetch = async (url: string) => {
    calls.push(url);
    if (error) return { ok: false, status: 403 };
    const cursor = url.includes("cursor=");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        key: "targets",
        nextCursor: cursor ? null : "second-page",
        versions: [
          {
            version: cursor ? 1 : 2,
            updatedBy: "<actor>",
            updatedAt: "2026-11-02T00:00:00Z",
            approval: cursor
              ? "revoked"
              : {
                  state: "approved",
                  version: 2,
                  actor: "<approver>",
                  at: "2026-11-02T00:00:00Z",
                },
            value: { internal: "DO_NOT_RENDER" },
          },
          ...(cursor
            ? [
                {
                  version: 0,
                  approval: null,
                  value: { internal: "DO_NOT_RENDER" },
                },
              ]
            : []),
        ],
      }),
    };
  };
  const document = {
    body: make("body"),
    querySelector: () => page,
    createElement: make,
    getElementById: (id: string) => (id === "target-history" ? root : null),
    addEventListener() {},
  };
  const ctx = createContext({
    document,
    fetch,
    console,
    window: undefined as unknown,
  });
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  runInContext(
    runtime.replace(
      "  boot();\n})();",
      "  me = { profile: { role: 'admin', admin: true }, pages: ['settings', 'compliance'], units: [] }; window.mockMe = me;\n})();",
    ),
    ctx,
  );
  expect(app).toContain("window.OCTA?.targetHistory?.();");
  expect(app).toContain("window.OCTA?.canAccessSettings?.()");
  await ctx.OCTA.targetHistory();
  expect(root.querySelector("ol")?.children[0].textContent).toContain(
    "approved",
  );
  expect(root.querySelector("ol")?.children[0].textContent).not.toContain(
    "DO_NOT_RENDER",
  );
  expect(root.querySelector("ol")?.children[0].textContent).not.toContain(
    "<approver>",
  );
  await root.querySelector("button")!.onclick!();
  expect(calls[1]).toBe(
    "/uat/api/octa/settings/targets/history?cursor=second-page",
  );
  expect(root.querySelector("ol")?.children[1].textContent).toContain(
    "revoked",
  );
  expect(root.querySelector("ol")?.children[2].textContent).toContain(
    "not recorded",
  );
  // Re-render after a save or route reload starts at page one, never a stale cursor.
  root.replaceChildren(status);
  await ctx.OCTA.targetHistory();
  expect(calls[2]).toBe("/uat/api/octa/settings/targets/history");
  error = true;
  await ctx.OCTA.targetHistory();
  expect(status.textContent).toContain("Not authorized");
  runInContext("mockMe.pages = ['compliance']", ctx);
  const count = calls.length;
  await ctx.OCTA.targetHistory();
  await expect(ctx.OCTA.store.getItem("octaExceptions")).rejects.toThrow(
    "Not authorized",
  );
  expect(calls).toHaveLength(count);
});
