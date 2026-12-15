import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const runtime = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);

it("staff UI saves scoped edits, reloads, reports conflicts and denies other roles", async () => {
  type Node = {
    tag: string;
    textContent: string;
    value: string;
    checked: boolean;
    disabled: boolean;
    isConnected: boolean;
    children: Node[];
    onclick?: () => void;
    onsubmit?: (e: { preventDefault(): void }) => Promise<void>;
    style: object;
    dataset: Record<string, string>;
    append(...nodes: Node[]): void;
    prepend(...nodes: Node[]): void;
    replaceChildren(...nodes: Node[]): void;
    setAttribute(name: string, value: string): void;
    addEventListener(): void;
    showModal(): void;
    close(): void;
    remove(): void;
  };
  const all: Node[] = [];
  const make = (tag: string): Node => {
    const n: Node = {
      tag,
      textContent: "",
      value: "",
      checked: false,
      disabled: false,
      isConnected: true,
      children: [],
      style: {},
      dataset: {},
      append(...nodes) {
        this.children.push(...nodes);
        if (this.tag === "select") {
          const selected = nodes.find(
            (node) => (node as Node & { selected?: boolean }).selected,
          );
          if (selected) this.value = selected.value;
        }
      },
      prepend(...nodes) {
        this.children.unshift(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = nodes;
      },
      setAttribute() {},
      addEventListener() {},
      showModal() {},
      close() {},
      remove() {
        this.isConnected = false;
      },
    };
    all.push(n);
    return n;
  };
  const root = make("div");
  const page = make("div");
  const document = {
    body: make("body"),
    querySelector: () => page,
    querySelectorAll: () => [],
    createElement: make,
    getElementById: (id: string) => (id === "staff-directory" ? root : null),
    addEventListener() {},
  };
  let version = 1;
  let conflict = false;
  const writes: Array<{
    user: { unitKeys: string[]; pages: string[]; disabled: boolean };
    expectedVersion: number;
  }> = [];
  let reads = 0;
  const fetch = async (
    path: string,
    options: { method?: string; body?: string } = {},
  ) => {
    if (path !== "/uat/api/octa/users" && path !== "/uat/api/octa/users/uh")
      throw Error(path);
    if (options.method === "PUT") {
      writes.push(JSON.parse(options.body!));
      if (conflict) return { ok: false, status: 409 };
      version++;
      return { ok: true, status: 200, json: async () => ({ version }) };
    }
    reads++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        users: [
          {
            userId: "uh",
            displayName: "UH",
            role: "unit-head",
            unitKeys: ["hitech"],
            pages: ["compliance"],
            disabled: version > 1,
            version,
          },
        ],
      }),
    };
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
      `  me = { profile: { role: 'admin', admin: true }, pages: ['settings'], units: [{ key: 'hitech', label: 'Hitech' }], clusters: [] }; window.mockMe = me;\n})();`,
    ),
    ctx,
  );
  await runInContext("OCTA.staffDirectory()", ctx);
  expect(reads).toBe(1);
  const edit = () =>
    all.filter((n) => n.tag === "button" && n.textContent === "Edit").at(-1)!;
  // The Role select by its options, not its place: the form has other selects after it.
  const roleSelect = () =>
    all
      .filter(
        (n) =>
          n.tag === "select" && n.children.some((o) => o.value === "unit-head"),
      )
      .at(-1)!;
  edit().onclick!();
  let form = all.filter((n) => n.tag === "form").at(-1)!;
  roleSelect().value = "unit-head";
  const boxes = all.filter((n) => n.tag === "input" && n.checked);
  expect(boxes.length).toBeGreaterThan(0);
  const disabled = all.filter((n) => n.tag === "input").at(-1)!;
  disabled.checked = true;
  await form.onsubmit!({ preventDefault() {} });
  expect(reads).toBe(2);
  expect(writes[0]).toMatchObject({
    expectedVersion: 1,
    user: {
      role: "unit-head",
      unitKeys: ["hitech"],
      pages: ["compliance"],
      disabled: true,
    },
  });
  conflict = true;
  edit().onclick!();
  form = all.filter((n) => n.tag === "form").at(-1)!;
  roleSelect().value = "unit-head";
  await form.onsubmit!({ preventDefault() {} });
  expect(all.filter((n) => n.tag === "p").at(-1)!.textContent).toMatch(
    /Version stale/,
  );
  expect(reads).toBe(2);
  runInContext("mockMe.profile.admin = false", ctx);
  await runInContext("OCTA.staffDirectory()", ctx);
  expect(reads).toBe(2);
});
