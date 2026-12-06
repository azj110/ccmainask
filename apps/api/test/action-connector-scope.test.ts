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
import { deps, type Item } from "../src/octa/platform/store.js";

// In-memory platform table: user records, notes and tool-call records (no DynamoDB in tests).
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
  const principalOf = (userId: string) => ({
    userId,
    displayName: `Test ${userId}`,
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
  });
  const known = ["viewer", "uh.banjara"];
  const sessions = new Map<string, Record<string, unknown>>();
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: "a".repeat(64),
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
    users: {
      async findByUsername(username) {
        return known.includes(username)
          ? { username, passwordHash, principal: principalOf(username) }
          : null;
      },
      async findPrincipalByUserId(userId) {
        return known.includes(userId) ? principalOf(userId) : null;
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

async function connect(
  app: Awaited<ReturnType<typeof setup>>,
  username = "viewer",
) {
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
    .send({ request: sealed, username, password: PASS })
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

describe("Action MCP scope through the connector (US-0.1, US-0.10)", () => {
  it("scopes each call to the caller's units and records every call", async () => {
    items.clear();
    items.set(key("OCTA#USERS", "USER#uh.banjara"), {
      pk: "OCTA#USERS",
      sk: "USER#uh.banjara",
      user: {
        role: "unit-head",
        displayName: "Unit Head Banjara",
        unitKeys: ["banjara"],
      },
      version: 1,
    });
    const app = await setup();
    const { token } = await connect(app, "uh.banjara");
    const call = (id: number, name: string, args: object = {}) =>
      rpc(app, token, {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }).expect(200);
    const other = await call(1, "op_to_ip", {
      units: ["hitech"],
      from_month: "2026-10",
      to_month: "2026-11",
    });
    expect(other.body.result.isError).toBe(true);
    expect(other.body.result.content[0].text).toContain(
      "You may see: Banjara Hills (banjara)",
    );
    const cluster = await call(2, "kpi_summary", {
      units: ["hyderabad"],
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(cluster.body.result.content[0].text).toContain("Not in your units");
    // Own unit: passes the scope check and reaches the warehouse (not connected in tests).
    const own = await call(3, "kpi_summary", {
      units: ["banjara"],
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(own.body.result.content[0].text).toContain("not connected");
    await call(4, "define", { term: "opip" });

    const viewer = await connect(app, "viewer");
    const none = await rpc(app, viewer.token, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "op_to_ip",
        arguments: {
          units: ["all"],
          from_month: "2026-10",
          to_month: "2026-10",
        },
      },
    }).expect(200);
    expect(none.body.result.content[0].text).toContain("no units");

    const records = [...items.values()]
      .filter((i) => i.pk.startsWith("ACTION#TOOLCALL#"))
      .sort((a, b) => a.sk.localeCompare(b.sk));
    expect(
      records.map((r) => [
        r.userId,
        r.role,
        r.tool,
        r.outcome,
        r.reason ?? null,
        r.scope,
      ]),
    ).toEqual([
      ["uh.banjara", "unit-head", "op_to_ip", "refused", "out_of_scope", []],
      ["uh.banjara", "unit-head", "kpi_summary", "refused", "out_of_scope", []],
      [
        "uh.banjara",
        "unit-head",
        "kpi_summary",
        "error",
        "invalid_input",
        ["banjara"],
      ],
      ["uh.banjara", "unit-head", "define", "ok", null, []],
      ["viewer", "none", "op_to_ip", "refused", "no_units", []],
    ]);
    items.clear();
  });
});
