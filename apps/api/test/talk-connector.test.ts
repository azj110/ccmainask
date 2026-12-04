import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createDefaultAuthDependencies, hashPassword } from "@aster/auth";
import {
  NONCLINICAL_SCOPE,
  type NonclinicalRuntimeDependencies,
} from "@aster/runtime";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "../src/nonclinical-app.js";
import { internalGet } from "../src/talk/dispatch.js";
import { deps, type Item } from "../src/octa/platform/store.js";

// In-memory platform table for the analyst permission and rules (no DynamoDB in tests).
const items = new Map<string, Item>();
const key = (pk: string, sk: string) => `${pk}|${sk}`;
deps.tables.config = "test-config";
deps.db = {
  async get(_t, pk, sk) {
    return items.get(key(pk, sk));
  },
  async query(_t, pk, opts) {
    return {
      items: [...items.values()].filter(
        (i) => i.pk === pk && i.sk.startsWith(opts?.prefix ?? ""),
      ),
    };
  },
  async transact(puts) {
    for (const p of puts)
      if (p.remove) items.delete(key(p.item.pk, p.item.sk));
      else items.set(key(p.item.pk, p.item.sk), p.item);
    return true;
  },
  async delete(_t, pk, sk) {
    items.delete(key(pk, sk));
  },
  async bump() {
    return true;
  },
};

const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  NODE_ENV: "production",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
  ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
  APP_RELEASE_ID: "stage1-test",
  ALLOWED_ORIGIN: "https://example.test",
  API_GATEWAY_HOST: "abc123.execute-api.ap-south-1.amazonaws.com",
};
const PASS = "test-password";
const HOST = { Host: "example.test" };
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

async function setup() {
  const passwordHash = await hashPassword(PASS);
  const principal = {
    userId: "viewer",
    displayName: "Test Viewer",
    roleId: "nonclinical-viewer",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [{ ...NONCLINICAL_SCOPE }],
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
      admin: false,
    },
  };
  const sessions = new Map<string, Record<string, unknown>>();
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: "a".repeat(64),
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
    users: {
      async findByUsername(username) {
        return username === "viewer"
          ? { username, passwordHash, principal }
          : null;
      },
      async findPrincipalByUserId(userId) {
        return userId === "viewer" ? principal : null;
      },
      async findLoginFailures() {
        return null;
      },
      async recordLoginFailure() {},
      async clearLoginFailures() {},
    },
    sessions: {
      async create(record) {
        sessions.set(record.tokenHash, record);
      },
      async findByTokenHash(hash) {
        return (sessions.get(hash) ?? null) as never;
      },
      async updateIdleExpiry() {},
      async revoke() {},
    },
  });
  const dependencies: NonclinicalRuntimeDependencies = {
    profile: "nonclinical",
    scope: NONCLINICAL_SCOPE,
    auth,
    async activateFirstUser() {
      return false;
    },
    async limitActivation() {
      return true;
    },
    async limitLogin() {
      return true;
    },
    serviceWindowRepository: {
      async findServiceWindowConfig() {
        return { days: 7, version: 0, source: "default" };
      },
      async listServiceWindowAudit() {
        return { entries: [], nextBeforeVersion: null };
      },
      async saveServiceWindowConfig() {
        return { status: "conflict" };
      },
    },
    governanceRateLimiter: {
      async consume() {
        return true;
      },
    },
    readinessChecks: [{ name: "nonclinical-dynamodb", async check() {} }],
  };
  return createNonclinicalApp(
    validateNonclinicalApiEnv(env),
    dependencies,
    async () => {
      throw new Error("redshift unavailable in tests");
    },
  );
}

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");

async function connect(app: Awaited<ReturnType<typeof setup>>) {
  const reg = await request(app)
    .post("/oauth/register")
    .set(HOST)
    .send({ redirect_uris: [CALLBACK], client_name: "Claude" })
    .expect(201);
  const clientId = reg.body.client_id as string;
  const page = await request(app)
    .get("/oauth/authorize")
    .set(HOST)
    .query({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
    })
    .expect(200);
  const sealed = /name="request" value="([^"]+)"/.exec(page.text)![1]!;
  const signedIn = await request(app)
    .post("/oauth/authorize")
    .set({ ...HOST, Origin: "https://example.test" })
    .type("form")
    .send({ request: sealed, username: "viewer", password: PASS })
    .expect(302);
  const back = new URL(signedIn.headers.location as string);
  expect(back.origin + back.pathname).toBe(CALLBACK);
  expect(back.searchParams.get("state")).toBe("xyz");
  const token = await request(app)
    .post("/oauth/token")
    .set(HOST)
    .type("form")
    .send({
      grant_type: "authorization_code",
      code: back.searchParams.get("code"),
      redirect_uri: CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
    })
    .expect(200);
  return { clientId, back, token: token.body.access_token as string };
}

const rpc = (
  app: Awaited<ReturnType<typeof setup>>,
  token: string,
  body: object,
) =>
  request(app)
    .post("/mcp")
    .set({ ...HOST, Authorization: `Bearer ${token}` })
    .send(body);

describe("Claude connector", () => {
  it("publishes OAuth metadata and challenges an unsigned call", async () => {
    const app = await setup();
    const meta = await request(app)
      .get("/.well-known/oauth-authorization-server")
      .set(HOST)
      .expect(200);
    expect(meta.body.code_challenge_methods_supported).toEqual(["S256"]);
    const res = await request(app)
      .post("/mcp")
      .set(HOST)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      .expect(401);
    expect(res.headers["www-authenticate"]).toContain("resource_metadata=");
  });

  it("refuses redirect addresses other than Claude's and loopback", async () => {
    const app = await setup();
    await request(app)
      .post("/oauth/register")
      .set(HOST)
      .send({ redirect_uris: ["https://evil.example/cb"] })
      .expect(400);
  });

  it("rejects a wrong password with the sign-in page, not a redirect", async () => {
    const app = await setup();
    const reg = await request(app)
      .post("/oauth/register")
      .set(HOST)
      .send({ redirect_uris: [CALLBACK] });
    const page = await request(app).get("/oauth/authorize").set(HOST).query({
      response_type: "code",
      client_id: reg.body.client_id,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    // The form posts to the full public address, so a copy served under /uat/ keeps its stage.
    expect(page.text).toMatch(/action="https:\/\/[^"]+\/oauth\/authorize"/);
    const sealed = /name="request" value="([^"]+)"/.exec(page.text)![1]!;
    const res = await request(app)
      .post("/oauth/authorize")
      .set({ ...HOST, Origin: "https://example.test" })
      .type("form")
      .send({ request: sealed, username: "viewer", password: "wrong" })
      .expect(401);
    expect(res.text).toContain("User ID or password is wrong.");
  });

  it("signs in, exchanges the code with PKCE and answers MCP calls", async () => {
    const app = await setup();
    const { token, clientId, back } = await connect(app);
    // A wrong verifier cannot redeem the code.
    await request(app)
      .post("/oauth/token")
      .set(HOST)
      .type("form")
      .send({
        grant_type: "authorization_code",
        code: back.searchParams.get("code"),
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: "x".repeat(43),
      })
      .expect(400);
    const init = await rpc(app, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    }).expect(200);
    expect(init.body.result.serverInfo.name).toBe("command-center");
    await rpc(app, token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }).expect(202);
    const list = await rpc(app, token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    }).expect(200);
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(
      [
        "get_context",
        "recall",
        "remember",
        "forget",
        "query_data",
        "kpi_summary",
        "op_to_ip",
        "volume_trend",
        "pipeline",
        "doctor_impact",
        "doctor_trend",
        "specialty_compare",
        "slm_performance",
        "update_profile",
        "lead_detail",
        "get_result",
        "my_units",
        "get_kpis",
        "compare_units",
        "define",
        "get_rules",
      ],
    );
    // Tool definitions ride on every request, so they are kept small (token budget).
    expect(JSON.stringify(list.body.result.tools).length).toBeLessThan(12000);
    const def = await rpc(app, token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "define", arguments: { term: "opip" } },
    }).expect(200);
    expect(def.body.result.content[0].text).toContain("K21");
    const badDate = await rpc(app, token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "get_kpis", arguments: { from: "March" } },
    }).expect(200);
    expect(badDate.body.result.isError).toBe(true);
  });

  it("reads through the app's own routes as the signed-in user", async () => {
    const app = await setup();
    const signedIn = await request(app)
      .post("/auth/login")
      .set({ ...HOST, Origin: "https://example.test" })
      .send({ username: "viewer", password: PASS })
      .expect(200);
    const cookie = (
      signedIn.headers["set-cookie"] as unknown as string[]
    )[0]!.split(";")[0]!;
    const res = await internalGet(app, "/auth/session", {
      host: "example.test",
      cookie,
    });
    expect(res.status).toBe(200);
    expect(
      (res.body as { principal: { userId: string } }).principal.userId,
    ).toBe("viewer");
    const none = await internalGet(app, "/auth/session", {
      host: "example.test",
    });
    expect(none.status).toBe(401);
  });

  it("gives every user context, memory and open SQL on cc_ai only", async () => {
    const app = await setup();
    const { token } = await connect(app);
    const call = (id: number, name: string, args: object = {}) =>
      rpc(app, token, {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }).expect(200);
    const text = (r: { body: { result: { content: { text: string }[] } } }) =>
      r.body.result.content[0].text;
    expect(text(await call(1, "get_context"))).toContain("recall");
    expect(text(await call(10, "get_context"))).toContain("No profile yet");
    expect(
      text(
        await call(11, "update_profile", {
          role: "Cluster head, Hyderabad",
          focus_units: ["hyderabad"],
        }),
      ),
    ).toContain("Cluster head");
    const start = text(await call(12, "get_context"));
    expect(start).toContain("About you: Test Viewer (viewer)");
    expect(start).toContain("focus_units: hitech, banjara");
    expect(text(await call(2, "get_context", { topic: "payor" }))).toContain(
      "Scheme",
    );
    expect(text(await call(3, "recall", { question: "singareni payor" }))).toBe(
      "Nothing saved on this yet.",
    );
    expect(
      text(
        await call(4, "remember", {
          text: "Singareni stays CTI (owner, 1 Dec 2026).",
          topic: "payor",
          scope: "team",
        }),
      ),
    ).toContain("proposed to the team");
    const hit = text(
      await call(5, "recall", { question: "is Singareni CTI?" }),
    );
    expect(hit).toContain("Singareni stays CTI");
    const id = /\[([0-9a-f]{8})\]/.exec(hit)![1];
    // Not shared until an admin approves it; the author still recalls it.
    expect(text(await call(6, "get_context", { topic: "team" }))).not.toContain(
      id,
    );
    const raw = await call(7, "query_data", {
      question: "leads",
      sql: "SELECT COUNT(*) FROM ttd_raw.lead",
    });
    expect(raw.body.result.isError).toBe(true);
    expect(text(raw)).toContain("Only the cc_ai views");
    const notYet = await call(8, "query_data", {
      question: "advised",
      sql: "SELECT COUNT(*) FROM cc_ai.advice",
    });
    expect(text(notYet)).toContain("not connected");
    expect(text(await call(9, "forget", { id }))).toBe("Deleted.");
    items.clear();
  });
});
