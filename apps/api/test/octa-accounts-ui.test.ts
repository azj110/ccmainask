import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

const runtime = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);
const app = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);

type Node = {
  tag: string;
  id?: string;
  className?: string;
  textContent: string;
  value: string;
  type?: string;
  disabled: boolean;
  hidden: boolean;
  readOnly?: boolean;
  isConnected: boolean;
  children: Node[];
  parent?: Node;
  onclick?: () => void;
  oninput?: () => void;
  onsubmit?: (e: { preventDefault(): void }) => Promise<void>;
  style: object;
  dataset: Record<string, string>;
  firstChild?: Node;
  append(...nodes: Node[]): void;
  prepend(...nodes: Node[]): void;
  replaceChildren(...nodes: Node[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, fn: () => void): void;
  querySelectorAll(selector: string): Node[];
  closest(selector: string): Node | null;
  focus(): void;
  showModal(): void;
  close(): void;
  remove(): void;
};

let all: Node[];
let calls: { path: string; method?: string; body?: unknown; csrf?: string }[];
let answer: (
  path: string,
  method?: string,
) => {
  status: number;
  body?: unknown;
};
let ctx: ReturnType<typeof createContext>;
let replaced: string[];
let search: string;

function make(tag: string): Node {
  const listeners: Record<string, (() => void)[]> = {};
  const n: Node = {
    tag,
    textContent: "",
    value: "",
    disabled: false,
    hidden: false,
    isConnected: true,
    children: [],
    style: {},
    dataset: {},
    get firstChild() {
      return this.children[0];
    },
    append(...nodes) {
      for (const node of nodes) node.parent = this;
      this.children.push(...nodes);
    },
    prepend(...nodes) {
      this.children.unshift(...nodes);
    },
    replaceChildren(...nodes) {
      for (const node of this.children) node.isConnected = false;
      for (const node of nodes) {
        node.parent = this;
        node.isConnected = true;
      }
      this.children = nodes;
    },
    setAttribute() {},
    addEventListener(name, fn) {
      (listeners[name] ??= []).push(fn);
    },
    querySelectorAll(selector) {
      const out: Node[] = [];
      const walk = (x: Node) =>
        x.children.forEach((c) => {
          if (c.tag === selector) out.push(c);
          walk(c);
        });
      walk(this);
      return out;
    },
    closest(selector) {
      let x: Node | undefined = this;
      while (x && x.tag !== selector) x = x.parent;
      return x ?? null;
    },
    focus() {},
    showModal() {},
    close() {
      (listeners.close ?? []).forEach((fn) => fn());
    },
    remove() {
      this.isConnected = false;
      if (this.parent)
        this.parent.children = this.parent.children.filter((c) => c !== this);
    },
  };
  all.push(n);
  return n;
}
const texts = (root: Node): string[] => [
  root.textContent,
  ...root.children.flatMap(texts),
];
const visible = (root: Node, tag: string) =>
  root.querySelectorAll(tag).filter((n) => n.isConnected);
const byText = (root: Node, tag: string, text: string) =>
  visible(root, tag).find((n) => n.textContent === text);
const signin = () =>
  all.filter((n) => n.id === "octa-signin" && n.isConnected).at(-1)!;
const dialog = () =>
  all.filter((n) => n.id === "octa-dialog" && n.isConnected).at(-1)!;
const submit = (form: Node) => form.onsubmit!({ preventDefault() {} });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  all = [];
  calls = [];
  replaced = [];
  search = "";
  answer = () => ({ status: 200, body: {} });
  const root = make("div");
  const page = make("div");
  const body = make("body");
  const document = {
    body,
    querySelector: () => page,
    querySelectorAll: () => [],
    createElement: make,
    getElementById: (id: string) =>
      id === "staff-directory"
        ? root
        : (all.find((n) => n.id === id && n.isConnected) ?? null),
    addEventListener() {},
  };
  const fetch = async (
    path: string,
    options: {
      method?: string;
      body?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    calls.push({
      path,
      method: options.method,
      body: options.body ? JSON.parse(options.body) : undefined,
      csrf: options.headers?.["x-aster-csrf"],
    });
    const r = answer(path, options.method);
    return {
      ok: r.status < 400,
      status: r.status,
      json: async () => r.body ?? {},
    };
  };
  ctx = createContext({
    document,
    fetch,
    console,
    URLSearchParams,
    navigator: {
      clipboard: {
        writeText: async (v: string) =>
          void calls.push({ path: "clipboard", body: v }),
      },
    },
    window: undefined as unknown,
  });
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  ctx.location = {
    get search() {
      return search;
    },
    pathname: "/uat/",
    hash: "",
  };
  ctx.history = {
    state: null,
    replaceState: (_s: unknown, _t: string, url: string) =>
      void replaced.push(url),
  };
  runInContext(
    runtime.replace(
      "  boot();\n})();",
      `  window.T = { login, forgotPassword, resetPassword, resetTokenFromAddress };
  me = { profile: { role: 'admin', admin: true }, pages: ['settings'], units: [{ key: 'hitech', label: 'Hitech' }], clusters: [] };
  window.OCTA_PRINCIPAL = { userId: 'boss' };
})();`,
    ),
    ctx,
  );
});

describe("sign-in page", () => {
  it("asks for user ID, email or phone and links to Forgot password", async () => {
    runInContext("T.login()", ctx);
    const card = signin();
    expect(texts(card)).toContain("User ID, email or phone");
    expect(texts(card)).not.toContain("Username");
    byText(card, "input", "")!.value = "uh@care.test";
    byText(card, "button", "Forgot password?")!.onclick!();
    const forgot = signin();
    expect(texts(forgot)).toContain("Forgot password");
    const field = visible(forgot, "input")[0]!;
    expect(field.value).toBe("uh@care.test");
    answer = () => ({
      status: 202,
      body: {
        message:
          "If an account matches and has an email, a reset link has been sent.",
      },
    });
    await submit(visible(forgot, "form")[0]!);
    expect(calls.at(-1)).toEqual({
      path: "/uat/api/octa/account/forgot",
      method: "POST",
      body: { identifier: "uh@care.test" },
      csrf: "governed-mutation",
    });
    expect(texts(forgot)).toContain(
      "If an account matches and has an email, a reset link has been sent.",
    );
    expect(visible(forgot, "input")).toHaveLength(0);
    byText(forgot, "button", "Back to sign in")!.onclick!();
    expect(texts(signin())).toContain("Sign in");
  });

  it("reads ?reset= once, strips it from the address and sets a new password", async () => {
    const token = "A".repeat(43);
    search = `?reset=${token}&x=1`;
    expect(runInContext("T.resetTokenFromAddress()", ctx)).toBe(token);
    expect(replaced).toEqual(["/uat/?x=1"]);
    runInContext(`T.resetPassword(${JSON.stringify(token)})`, ctx);
    const card = signin();
    const [password, confirm] = visible(card, "input");
    const form = visible(card, "form")[0]!;
    password!.value = "a-brand-new-pass";
    confirm!.value = "a-different-pass";
    await submit(form);
    expect(texts(card)).toContain("The two passwords don't match.");
    expect(calls).toHaveLength(0);
    password!.value = "short";
    confirm!.value = "short";
    await submit(form);
    expect(texts(card)).toContain(
      "Use 12 or more characters for the new password.",
    );
    password!.value = confirm!.value = "a-brand-new-pass";
    answer = () => ({ status: 204 });
    await submit(form);
    expect(calls.at(-1)).toMatchObject({
      path: "/uat/api/octa/account/reset",
      method: "POST",
      body: { token, password: "a-brand-new-pass" },
      csrf: "governed-mutation",
    });
    expect(texts(signin())).toContain(
      "Password set. Sign in with your new password.",
    );
  });

  it("says plainly when a link has expired or was used, with a way back to Forgot password", async () => {
    runInContext(`T.resetPassword(${JSON.stringify("B".repeat(43))})`, ctx);
    const card = signin();
    const [password, confirm] = visible(card, "input");
    password!.value = confirm!.value = "a-brand-new-pass";
    answer = () => ({ status: 400, body: { error: "reset_link_invalid" } });
    await submit(visible(card, "form")[0]!);
    expect(texts(card)).toContain(
      "This reset link has expired or was already used. Ask for a new one.",
    );
    expect(byText(card, "button", "Forgot password?")).toBeTruthy();
    runInContext(`T.resetPassword("not-a-token")`, ctx);
    expect(texts(signin())).toContain(
      "This reset link has expired or was already used. Ask for a new one.",
    );
  });
});

describe("Settings › Users", () => {
  const users = [
    { userId: "boss", displayName: "Boss", role: "admin", version: 1 },
    {
      userId: "uh",
      displayName: "UH",
      role: "unit-head",
      unitKeys: ["hitech"],
      email: "uh@care.test",
      phone: "9876543210",
      version: 3,
    },
    {
      userId: "nomail",
      displayName: "No Mail",
      role: "unit-user",
      unitKeys: ["hitech"],
      version: 1,
    },
  ];
  const root = () => all.find((n) => n.tag === "div")!;
  const rowButton = (text: string, n: number) =>
    visible(root(), "button").filter((b) => b.textContent === text)[n]!;
  beforeEach(async () => {
    answer = (path, method) =>
      method ? { status: 200, body: {} } : { status: 200, body: { users } };
    await runInContext("OCTA.staffDirectory()", ctx);
  });

  it("offers Reset password and Delete on other rows but not your own", () => {
    expect(
      visible(root(), "button").filter((b) => b.textContent === "Edit"),
    ).toHaveLength(3);
    expect(
      visible(root(), "button").filter((b) => b.textContent === "Delete"),
    ).toHaveLength(2);
    expect(
      visible(root(), "button").filter(
        (b) => b.textContent === "Reset password",
      ),
    ).toHaveLength(2);
  });

  it("sets a temporary password, shows it once with Copy", async () => {
    rowButton("Reset password", 0).onclick!();
    const d = dialog();
    expect(texts(d)).toContain("Email a reset link");
    byText(d, "button", "Set a temporary password")!.onclick!();
    answer = (_p, method) =>
      method
        ? {
            status: 200,
            body: { userId: "uh", temporaryPassword: "Temp-Pass-123456789" },
          }
        : { status: 200, body: { users } };
    await submit(visible(d, "form")[0]!);
    expect(calls.find((c) => c.method === "POST")).toMatchObject({
      path: "/uat/api/octa/users/uh/password",
      body: { mode: "temporary" },
      csrf: "governed-mutation",
    });
    const shown = visible(d, "input")[0]!;
    expect(shown.value).toBe("Temp-Pass-123456789");
    expect(shown.readOnly).toBe(true);
    expect(texts(d).join(" ")).toMatch(/won't be shown again/);
    await submit(visible(d, "form")[0]!);
    expect(calls.at(-1)).toEqual({
      path: "clipboard",
      body: "Temp-Pass-123456789",
    });
    expect(texts(d)).toContain("Copied.");
  });

  it("emails a reset link when the account has an email, and explains when it has none", async () => {
    rowButton("Reset password", 0).onclick!();
    let d = dialog();
    byText(d, "button", "Email a reset link")!.onclick!();
    answer = (_p, method) =>
      method
        ? { status: 202, body: { emailed: "uh@care.test" } }
        : { status: 200, body: { users } };
    await submit(visible(d, "form")[0]!);
    await flush();
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      mode: "email",
    });
    expect(texts(d).join(" ")).toMatch(/Reset link sent to uh@care.test/);
    rowButton("Reset password", 1).onclick!();
    d = dialog();
    expect(byText(d, "button", "Email a reset link")).toBeUndefined();
    expect(texts(d).join(" ")).toMatch(/No email on this account/);
  });

  it("deletes only after the user ID is typed, and shows the server's refusal", async () => {
    rowButton("Delete", 0).onclick!();
    const d = dialog();
    const typed = visible(d, "input")[0]!;
    const go = byText(d, "button", "Delete account")!;
    expect(go.disabled).toBe(true);
    typed.value = "u";
    typed.oninput!();
    expect(go.disabled).toBe(true);
    await submit(visible(d, "form")[0]!);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    // Labels show in capitals, so the ID typed as seen there is accepted (owner report 2026-12-07).
    typed.value = "UH";
    typed.oninput!();
    expect(go.disabled).toBe(false);
    typed.value = "uh";
    typed.oninput!();
    expect(go.disabled).toBe(false);
    answer = (path, method) =>
      method === "DELETE"
        ? { status: 400, body: { error: "last_admin" } }
        : { status: 200, body: { users } };
    await submit(visible(d, "form")[0]!);
    expect(calls.at(-1)).toMatchObject({
      path: "/uat/api/octa/users/uh",
      method: "DELETE",
      csrf: "governed-mutation",
    });
    expect(texts(d)).toContain(
      "This is the last active admin. Add another admin before deleting this one.",
    );
    answer = (path, method) =>
      method === "DELETE"
        ? { status: 200, body: { deleted: true } }
        : { status: 200, body: { users } };
    const reads = calls.filter((c) => !c.method).length;
    await submit(visible(d, "form")[0]!);
    await flush();
    expect(d.isConnected).toBe(false);
    expect(calls.filter((c) => !c.method).length).toBe(reads + 1);
  });

  it("edits the phone, and names an email or phone another account has", async () => {
    rowButton("Edit", 1).onclick!();
    const d = dialog();
    const phone = visible(d, "input").find((i) => i.type === "tel")!;
    expect(phone.value).toBe("9876543210");
    phone.value = "12345";
    await submit(visible(d, "form")[0]!);
    expect(texts(d).join(" ")).toMatch(/10-digit mobile number/);
    phone.value = "+91 98765-00000";
    answer = (path, method) =>
      method === "PUT"
        ? { status: 409, body: { error: "phone_in_use" } }
        : { status: 200, body: { users } };
    await submit(visible(d, "form")[0]!);
    expect(calls.at(-1)!.body).toMatchObject({
      user: { phone: "9876500000" },
    });
    expect(texts(d).join(" ")).toMatch(
      /Another account already has this phone number/,
    );
  });
});

it("the Add user form has a Phone field and sends it normalized", () => {
  expect(app).toContain(
    '["au-phone", "Phone (mobile; can be used to sign in)", "tel"]',
  );
  expect(app).toMatch(/\.\.\.\(phone \? \{ phone \} : \{\}\)/);
  expect(app).toMatch(/window\.OCTA\.contactClash\?\.\(e\)/);
});
