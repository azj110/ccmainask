/**
 * The connector (talk/index.ts mountTalk) on a bare Express app with synthetic sign-in, principals and
 * runners, for the demo-mode tests. Import it only after the demo environment is set (it loads the unit
 * catalogue). It imports nothing from apps/api/src/demo, so it runs the same on the code before this lane.
 */
import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import {
  mountTalk,
  type TalkOptions,
} from "../../../apps/api/src/talk/index.js";
import type { Principal } from "../../../apps/api/src/action/contracts.js";
import type {
  MemoryEntry,
  MemoryStore,
  Profile,
} from "../../../apps/api/src/talk/memory.js";
import type { Runner } from "../../../apps/api/src/talk/cc-ai.js";

export const HOST = { Host: "example.test" };
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const b64 = (b: Buffer) => b.toString("base64url");

export function memoryStore(): MemoryStore {
  const items: MemoryEntry[] = [];
  const profiles = new Map<string, Profile>();
  let n = 0;
  return {
    async add(e) {
      const entry: MemoryEntry = {
        id: `m${(n += 1)}`,
        at: "2026-01-01T00:00:00.000Z",
        kind: e.kind,
        topic: e.topic,
        text: e.text,
        author: e.author,
        ...(e.sql ? { sql: e.sql } : {}),
        ...(e.kind === "team" ? { status: e.status ?? "pending" } : {}),
      };
      items.push(entry);
      return entry;
    },
    async list(userId) {
      return items.filter((e) => e.kind !== "personal" || e.author === userId);
    },
    async pending() {
      return items.filter((e) => e.status === "pending");
    },
    async review() {
      return null;
    },
    async remove() {
      return "not_found";
    },
    async getProfile(userId) {
      return profiles.get(userId) ?? null;
    },
    async setProfile(userId, patch) {
      const p = { ...(profiles.get(userId) ?? {}), ...patch };
      profiles.set(userId, p);
      return p;
    },
  };
}

export type Harness = {
  app: express.Express;
  sql: string[];
  token: (user: string) => Promise<string>;
  rpc: (token: string, body: object) => request.Test;
  call: (
    token: string,
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }>;
};

export function harness(
  principals: Record<string, Principal>,
  extra: Partial<TalkOptions> = {},
  answer: Runner = async () => ({ columns: ["n"], rows: [[1]] }),
): Harness {
  const app = express();
  const sql: string[] = [];
  const run: Runner = async (q) => {
    sql.push(q);
    return answer(q);
  };
  app.get("/auth/session", (req, res) => {
    const user = /sid=([a-z0-9-]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (!user || !principals[user]) return void res.status(401).end();
    res.json({
      principal: {
        userId: user,
        displayName: `Synthetic ${user}`,
        scope: { admin: user.endsWith("admin") },
      },
    });
  });
  mountTalk(app, {
    allowedOrigin: "https://example.test",
    allowedHost: "example.test",
    sessionSecret: "a".repeat(64),
    sessionMaxAgeSeconds: 3600,
    cookieName: "sid",
    signIn: async (typed) =>
      principals[typed]
        ? { status: "authenticated", sessionToken: typed }
        : { status: "invalid_credentials" },
    guarded: (h) => (req, res, next) =>
      Promise.resolve(h(req, res, next)).catch(next),
    askStore: {
      isAnalyst: async () => false,
    } as unknown as TalkOptions["askStore"],
    analysis: null,
    memory: memoryStore(),
    ccAi: {
      full: { run, resume: async () => ({ columns: [], rows: [] }) },
      masked: { run, resume: async () => ({ columns: [], rows: [] }) },
    },
    loadPrincipal: async (id) => principals[id] ?? null,
    recordToolCall: async () => undefined,
    ledgerTools: async () => {
      throw new Error("no ledger in these tests");
    },
    ...extra,
  });

  const token = async (user: string) => {
    const reg = await request(app)
      .post("/oauth/register")
      .set(HOST)
      .send({ redirect_uris: [CALLBACK], client_name: "Claude" })
      .expect(201);
    const clientId = reg.body.client_id as string;
    const verifier = b64(randomBytes(32));
    const challenge = b64(createHash("sha256").update(verifier).digest());
    const page = await request(app)
      .get("/oauth/authorize")
      .set(HOST)
      .query({
        response_type: "code",
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })
      .expect(200);
    const sealed = /name="request" value="([^"]+)"/.exec(page.text)![1]!;
    const signedIn = await request(app)
      .post("/oauth/authorize")
      .set({ ...HOST, Origin: "https://example.test" })
      .type("form")
      .send({ request: sealed, username: user, password: "synthetic" })
      .expect(302);
    const code = new URL(signedIn.headers.location as string).searchParams.get(
      "code",
    );
    const t = await request(app)
      .post("/oauth/token")
      .set(HOST)
      .type("form")
      .send({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: verifier,
      })
      .expect(200);
    return t.body.access_token as string;
  };
  const rpc = (tok: string, body: object) =>
    request(app)
      .post("/mcp")
      .set({ ...HOST, Authorization: `Bearer ${tok}` })
      .send(body);
  let id = 100;
  const call = async (
    tok: string,
    name: string,
    args: Record<string, unknown> = {},
  ) => {
    const r = await rpc(tok, {
      jsonrpc: "2.0",
      id: (id += 1),
      method: "tools/call",
      params: { name, arguments: args },
    }).expect(200);
    return {
      text: String(r.body.result.content[0].text),
      isError: r.body.result.isError === true,
    };
  };
  return { app, sql, token, rpc, call };
}

/** The login page the connector shows for a fresh authorization request. */
export async function loginPageText(app: express.Express): Promise<string> {
  const reg = await request(app)
    .post("/oauth/register")
    .set(HOST)
    .send({ redirect_uris: [CALLBACK], client_name: "Claude" })
    .expect(201);
  const page = await request(app)
    .get("/oauth/authorize")
    .set(HOST)
    .query({
      response_type: "code",
      client_id: reg.body.client_id,
      redirect_uri: CALLBACK,
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
    })
    .expect(200);
  return page.text.replace(/name="request" value="[^"]+"/, "");
}
