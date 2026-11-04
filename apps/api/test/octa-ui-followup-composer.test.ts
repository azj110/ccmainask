import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";

class Node {
  children: Node[] = [];
  text = "";
  value = "";
  disabled = false;
  hidden = false;
  style = {};
  id = "";
  onload?: () => void;
  onsubmit?: (event: { preventDefault(): void }) => Promise<void>;
  onclick?: () => void;
  listeners = new Map<
    string,
    Set<(event: { preventDefault(): void }) => void>
  >();
  classList = { remove() {} };
  constructor(
    readonly tag: string,
    readonly doc: Doc,
  ) {}
  set textContent(s: string) {
    this.text = String(s);
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join(" ");
  }
  append(...nodes: Node[]) {
    this.children.push(...nodes);
    nodes.forEach((n) => {
      if (n.tag === "script") n.onload?.();
    });
  }
  prepend(n: Node) {
    this.children.unshift(n);
  }
  remove() {
    this.doc.body.children = this.doc.body.children.filter((n) => n !== this);
  }
  replaceChildren() {
    this.children = [];
    this.text = "";
  }
  setAttribute() {}
  addEventListener(
    type: string,
    fn: (event: { preventDefault(): void }) => void,
  ) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(
    type: string,
    fn: (event: { preventDefault(): void }) => void,
  ) {
    this.listeners.get(type)?.delete(fn);
  }
  showModal() {}
  close() {
    this.remove();
  }
  querySelectorAll(selector: string): Node[] {
    const all = this.children.flatMap((n) => [n, ...n.querySelectorAll("*")]);
    return all.filter(
      (n) => selector === "*" || selector.split(",").includes(n.tag),
    );
  }
}
class Doc {
  body = new Node("body", this);
  createElement(tag: string) {
    return new Node(tag, this);
  }
  querySelector(selector: string) {
    return selector === ".page" ? this.body.children[0] : null;
  }
  querySelectorAll(selector: string) {
    return selector === ".view" ? [] : this.body.querySelectorAll(selector);
  }
  getElementById(id: string) {
    return this.body.children.find((n) => n.id === id) || null;
  }
  addEventListener() {}
}

it("composer preserves one request ID, reconciles server state, and makes a new intent distinct", async () => {
  const doc = new Doc();
  doc.body.append(doc.createElement("main"));
  const posts: Record<string, unknown>[] = [];
  const records: {
    id: string;
    unitKey: string;
    page: string;
    deliveryStatus: string;
  }[] = [];
  let delivery = "pending";
  let unavailable = false;
  let conflict = false;
  let release: (() => void) | undefined;
  const context = createContext({
    document: doc,
    URLSearchParams,
    AbortController,
    DOMException,
    console,
    crypto: { randomUUID },
    addEventListener() {},
    fetch: async (
      path: string,
      options: { body?: string; method?: string } = {},
    ) => {
      const respond = (status: number, data: unknown) => ({
        ok: status < 400,
        status,
        json: async () => data,
      });
      if (path.endsWith("/auth/session"))
        return respond(200, { principal: { userId: "synthetic" } });
      if (path.endsWith("/me"))
        return respond(200, {
          userId: "synthetic",
          pages: ["pipeline"],
          units: [{ key: "hitech", label: "Hitech City" }],
          profile: { role: "unit-head", exportAndEmail: true },
          landing: "pipeline",
        });
      if (path.includes("/payload?"))
        return respond(200, {
          meta: { schemaVersion: "v21.1" },
          scope: { units: [{ unitId: "hitech", name: "Hitech City" }] },
          db: {},
          units: {},
        });
      if (path.endsWith("/actions/followup") && options.method === "POST") {
        const body = JSON.parse(options.body!) as Record<string, unknown>;
        posts.push(body);
        if (
          typeof body.requestId !== "string" ||
          !/^[A-Za-z0-9_-]{8,64}$/.test(body.requestId) ||
          body.unitKey !== "hitech" ||
          body.page !== "pipeline"
        )
          return respond(400, { error: "invalid_request" });
        const id = "synthetic-" + body.requestId;
        if (records.some((r) => r.id === id))
          return respond(409, { error: "request_already_recorded", id });
        records.push({
          id,
          unitKey: "hitech",
          page: "pipeline",
          deliveryStatus: delivery,
        });
        if (conflict)
          return respond(409, { error: "request_already_recorded", id });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return respond(delivery === "sent" ? 201 : 502, {
          id,
          deliveryStatus: delivery,
        });
      }
      if (path.endsWith("/followups"))
        return unavailable
          ? respond(503, {})
          : respond(200, { followups: records });
      throw Error("Unexpected request " + path);
    },
  });
  context.window = context;
  context.OCTA_RENDER = Object.assign(async () => ({}), {
    filters: () => ({ unit: "Hitech City" }),
  });
  runInContext(
    readFileSync(
      new URL("../../web/public/octa/runtime.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  await vi.waitFor(() => expect(doc.body.children[0]!.textContent).toBe(""));
  const open = async () => {
    await context.OCTA.compose(
      "slm@care.test",
      "Follow up",
      "Please follow up",
      true,
    );
    const dialog = doc.getElementById("octa-dialog")!;
    const form = dialog.querySelectorAll("form")[0]!;
    return {
      dialog,
      form,
      send: () => form.onsubmit!({ preventDefault() {} }),
    };
  };
  const first = await open();
  const pending = first.send();
  const duplicate = first.send();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ page: "pipeline", unitKey: "hitech" });
  expect(records).toHaveLength(1);
  release!();
  await Promise.all([pending, duplicate]);
  expect(first.dialog.textContent).toMatch(/pending/i);
  expect(posts).toHaveLength(1);
  await first.send();
  expect(posts).toHaveLength(1);
  records[0]!.deliveryStatus = "failed";
  const check = first.dialog
    .querySelectorAll("button")
    .find((b) => b.textContent === "Check status")!;
  await check.onclick!();
  expect(first.dialog.textContent).toMatch(/failed/i);
  unavailable = true;
  await check.onclick!();
  expect(first.dialog.textContent).toMatch(/unavailable/i);
  unavailable = false;
  const second = await open();
  delivery = "sent";
  const next = second.send();
  await vi.waitFor(() => expect(posts).toHaveLength(2));
  release!();
  await next;
  expect(posts[0]!.requestId).not.toBe(posts[1]!.requestId);
  expect(second.dialog.textContent).toMatch(/saved/i);
  expect(records).toHaveLength(2);
  conflict = true;
  delivery = "uncertain";
  const third = await open();
  await third.send();
  expect(third.dialog.textContent).toMatch(/unavailable or unconfirmed/i);
  expect(posts).toHaveLength(3);
  await third.send();
  expect(posts).toHaveLength(3);
  expect(records).toHaveLength(3);
});
