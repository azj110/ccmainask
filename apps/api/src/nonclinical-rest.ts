import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { admitted } from "@aster/runtime";
import type {
  HttpApiV2Event,
  HttpApiV2Response,
} from "./nonclinical-lambda.js";

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const token = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const pathPattern = /^\/[A-Za-z0-9_./-]*$/;
const mime = new Set([
  "text/html; charset=utf-8",
  "text/css; charset=utf-8",
  "application/javascript; charset=utf-8",
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/x-icon",
  "font/woff2",
]);
const reply = (statusCode: number, error: string) => ({
  statusCode,
  multiValueHeaders: {
    "content-type": ["application/json; charset=utf-8"],
    "cache-control": ["no-store"],
  } as Record<string, string[]>,
  body: JSON.stringify({ error }),
  isBase64Encoded: false,
});
export type RestResponse = ReturnType<typeof reply>;
export type AssetManifest = Record<
  string,
  { body: string; sha256: string; size: number; mime: string }
>;
const base64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DEFAULT_PAGE = "/assets/v21.html";
/**
 * Meta's WhatsApp webhook cannot send the Basic password. This one path skips it, for GET (Meta's
 * subscription check, with exactly its three hub.* query keys) and POST (events, no query string)
 * only. The app proves both itself: the verify token for GET, an HMAC signature of the raw body
 * with the app secret for POST. Every other check here still applies to it.
 */
const WHATSAPP_WEBHOOK = "/api/octa/whatsapp/webhook";
/**
 * The Claude connector's own paths (MCP, its OAuth server and discovery). They carry their own
 * sign-in (Command Center account, sealed bearer tokens), so the site password is not asked for
 * here (owner decision 3 Dec 2026): claude.ai cannot send it. Everything else keeps the gate.
 */
const CONNECTOR_PATH =
  /^\/(mcp|oauth\/(register|authorize|token)|\.well-known\/oauth-(protected-resource|authorization-server)(\/[A-Za-z0-9_-]+)*)$/;
const WEBHOOK_QUERY_KEYS = new Set([
  "hub.mode",
  "hub.challenge",
  "hub.verify_token",
]);
/**
 * Meta's check also repeats each key with an underscore (hub_mode, hub_challenge,
 * hub_verify_token; seen 7 Dec 2026). They are accepted and dropped: the app reads the dotted ones.
 */
const WEBHOOK_QUERY_ECHOES = new Set([
  "hub_mode",
  "hub_challenge",
  "hub_verify_token",
]);

export type Asset = { bytes: Buffer; mime: string; etag: string };
export function checkedAssets(manifest: unknown): Map<string, Asset> {
  if (!object(manifest) || !object(manifest["/index.html"]))
    throw new Error("Assets unavailable");
  const assets = new Map<string, Asset>();
  let total = 0;
  for (const [path, value] of Object.entries(manifest)) {
    if (
      !pathPattern.test(path) ||
      path.includes("//") ||
      path.split("/").some((part) => part.startsWith(".")) ||
      !object(value) ||
      Object.keys(value).sort().join(",") !== "body,mime,sha256,size" ||
      typeof value.body !== "string" ||
      !base64.test(value.body) ||
      !(
        mime.has(value.mime as string) ||
        (path === "/octa/chart.LICENSE.txt" &&
          value.mime === "text/plain; charset=utf-8")
      ) ||
      !Number.isSafeInteger(value.size) ||
      (value.size as number) > 1024 * 1024 ||
      typeof value.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.sha256)
    )
      throw new Error("Assets unavailable");
    const bytes = Buffer.from(value.body, "base64");
    total += bytes.length;
    if (
      bytes.length !== value.size ||
      total > 5 * 1024 * 1024 ||
      createHash("sha256").update(bytes).digest("hex") !== value.sha256
    )
      throw new Error("Assets unavailable");
    // A strong validator from the build's own hash: the same bytes get the same tag on every instance.
    assets.set(path, {
      bytes,
      mime: value.mime as string,
      etag: `"${(value.sha256 as string).slice(0, 32)}"`,
    });
  }
  if (assets.get("/index.html")?.mime !== "text/html; charset=utf-8")
    throw new Error("Assets unavailable");
  return assets;
}

/** REST proxy v1 only: gate before assets and API; v2 invocation reuses the hardened Express bridge. */
export async function adaptRest(
  input: unknown,
  invoke: (event: HttpApiV2Event) => Promise<HttpApiV2Response>,
  options: {
    apiId: string;
    digests: readonly [Buffer, Buffer];
    assets: Map<string, Asset>;
  },
): Promise<RestResponse> {
  const out = await adaptRestInner(input, invoke, options);
  logWebhookRefusal(input, out);
  return out;
}

/** Shape (names, counts, lengths; never values) of a refused webhook request, to see why Meta's call failed. */
function logWebhookRefusal(input: unknown, out: RestResponse): void {
  try {
    if (
      out.statusCode < 400 ||
      !object(input) ||
      input.path !== WHATSAPP_WEBHOOK
    )
      return;
    const shape = (v: unknown) =>
      object(v)
        ? Object.fromEntries(
            Object.entries(v).map(([k, x]) => [
              k,
              Array.isArray(x)
                ? x.map((e) => (typeof e === "string" ? e.length : typeof e))
                : typeof x,
            ]),
          )
        : v === null || v === undefined
          ? null
          : typeof v;
    console.log(
      JSON.stringify({
        event: "wa_webhook_request_refused",
        status: out.statusCode,
        error: out.body,
        method: input.httpMethod,
        resource: input.resource,
        headers: shape(input.multiValueHeaders),
        singleHeaders: object(input.headers)
          ? Object.keys(input.headers)
          : null,
        query: shape(input.multiValueQueryStringParameters),
        singleQuery: object(input.queryStringParameters)
          ? Object.keys(input.queryStringParameters)
          : null,
        body:
          input.body === null || input.body === undefined
            ? null
            : typeof input.body,
      }),
    );
  } catch {
    // diagnostics only
  }
}

async function adaptRestInner(
  input: unknown,
  invoke: (event: HttpApiV2Event) => Promise<HttpApiV2Response>,
  options: {
    apiId: string;
    digests: readonly [Buffer, Buffer];
    assets: Map<string, Asset>;
  },
): Promise<RestResponse> {
  try {
    if (
      !/^[a-z0-9]{10}$/.test(options.apiId) ||
      !object(input) ||
      !object(input.requestContext)
    )
      return reply(403, "forbidden");
    const context = input.requestContext;
    const host = `${options.apiId}.execute-api.ap-south-1.amazonaws.com`;
    if (
      context.apiId !== options.apiId ||
      context.stage !== "uat" ||
      context.domainName !== host ||
      !object(context.identity) ||
      typeof context.identity.sourceIp !== "string" ||
      !isIP(context.identity.sourceIp) ||
      context.httpMethod !== input.httpMethod
    )
      return reply(403, "forbidden");
    if (!object(input.multiValueHeaders) || !object(input.headers))
      return reply(400, "invalid_request");
    const headers: Record<string, string> = {};
    for (const [name, entries] of Object.entries(input.multiValueHeaders)) {
      const key = name.toLowerCase();
      if (
        !token.test(key) ||
        Object.hasOwn(headers, key) ||
        !Array.isArray(entries) ||
        entries.length !== 1 ||
        typeof entries[0] !== "string" ||
        /[\r\n\0]/.test(entries[0])
      )
        return reply(400, "invalid_request");
      headers[key] = entries[0];
    }
    const singles: Record<string, string> = {};
    for (const [name, value] of Object.entries(input.headers)) {
      const key = name.toLowerCase();
      if (
        !token.test(key) ||
        Object.hasOwn(singles, key) ||
        typeof value !== "string" ||
        /[\r\n\0]/.test(value) ||
        headers[key] !== value
      )
        return reply(400, "invalid_request");
      singles[key] = value;
    }
    if (
      Object.keys(singles).length !== Object.keys(headers).length ||
      headers.host !== host
    )
      return reply(403, "forbidden");
    const webhook =
      input.path === WHATSAPP_WEBHOOK &&
      input.resource === "/{proxy+}" &&
      (input.httpMethod === "GET" || input.httpMethod === "POST");
    const connector =
      typeof input.path === "string" && CONNECTOR_PATH.test(input.path);
    if (
      !webhook &&
      !connector &&
      !admitted(headers.authorization, options.digests)
    )
      return {
        ...reply(401, "unauthorized"),
        multiValueHeaders: {
          ...reply(401, "unauthorized").multiValueHeaders,
          "www-authenticate": ['Basic realm="Aster UAT"'],
        },
      };
    if (!connector) delete headers.authorization;
    if (
      typeof input.path !== "string" ||
      input.path.length > 512 ||
      !pathPattern.test(input.path) ||
      input.path.includes("//") ||
      input.path
        .split("/")
        .some(
          (part) =>
            part.startsWith(".") && !(connector && part === ".well-known"),
        ) ||
      typeof input.httpMethod !== "string" ||
      !/^[A-Z]+$/.test(input.httpMethod) ||
      !["/", "/{proxy+}"].includes(input.resource as string) ||
      (input.resource === "/" && input.path !== "/")
    )
      return reply(400, "invalid_request");
    const query = input.multiValueQueryStringParameters;
    if (query !== null && query !== undefined && !object(query))
      return reply(400, "invalid_request");
    const parts: string[] = [];
    for (const [key, values] of Object.entries(query ?? {})) {
      if (
        (webhook
          ? input.httpMethod !== "GET" ||
            !(WEBHOOK_QUERY_KEYS.has(key) || WEBHOOK_QUERY_ECHOES.has(key))
          : !(
              connector ? /^[a-z][a-z_]{0,31}$/ : /^[A-Za-z][A-Za-z0-9]{0,31}$/
            ).test(key)) ||
        !Array.isArray(values) ||
        values.length < 1 ||
        values.length > (["payorIds", "payorGroupIds"].includes(key) ? 16 : 1)
      )
        return reply(400, "invalid_request");
      for (const value of values) {
        if (
          typeof value !== "string" ||
          value.length > (connector ? 2048 : 256) ||
          [...value].some(
            (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
          )
        )
          return reply(400, "invalid_request");
        if (webhook && WEBHOOK_QUERY_ECHOES.has(key)) continue;
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
      }
    }
    const rawQueryString = parts.join("&");
    if (
      rawQueryString.length > (connector ? 8192 : 2048) ||
      (input.queryStringParameters !== null &&
        input.queryStringParameters !== undefined &&
        (!object(input.queryStringParameters) ||
          Object.entries(input.queryStringParameters).some(
            ([key, value]) =>
              !Array.isArray(query?.[key]) ||
              !(query[key] as string[]).includes(value as string),
          )))
    )
      return reply(400, "invalid_request");
    const cookie = headers.cookie;
    const cookies: string[] = [];
    if (cookie !== undefined) {
      const seen = new Set<string>();
      for (const item of cookie.split(";")) {
        const part = item.trim();
        const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=([^;,\s]*)$/.exec(part);
        if (!match || seen.has(match[1])) return reply(400, "invalid_request");
        seen.add(match[1]);
        cookies.push(part);
      }
    }
    delete headers.cookie;
    for (const key of Object.keys(headers))
      if (
        key === "forwarded" ||
        key === "x-real-ip" ||
        key.startsWith("x-forwarded-") ||
        ["content-length", "transfer-encoding", "connection"].includes(key)
      )
        delete headers[key];
    if (
      (input.isBase64Encoded !== true && input.isBase64Encoded !== false) ||
      (input.body !== null &&
        input.body !== undefined &&
        typeof input.body !== "string")
    )
      return reply(400, "invalid_request");
    const body = (input.body ?? undefined) as string | undefined;
    if (body && input.isBase64Encoded && !base64.test(body))
      return reply(400, "invalid_request");
    if (
      body &&
      Buffer.from(body, input.isBase64Encoded ? "base64" : "utf8").length >
        16 * 1024
    )
      return reply(413, "payload_too_large");
    // am-admin-gaps: ws-changes.js and ws-rules.js (the Changes and Rules pages) added to the ws- list.
    // am-worklist-ui: ws-worklist.js added to the workspace scripts served below.
    if (
      (input.httpMethod === "GET" || input.httpMethod === "HEAD") &&
      (input.path === "/" ||
        input.path.startsWith("/assets/") ||
        /^\/octa\/(?:chart\.js|chart\.LICENSE\.txt|octa-rules\.js|octa\.css|body\.html|runtime\.js|octa-app\.js|wa-(?:admin|connection|templates|recipients|triggers|alerts)\.js|wa\.css|ask\.js|ws-(?:api|ui|app|ops|day|board|action|raise|review|settings|prefs|journey|gallery|changes|rules|worklist|templates)\.js|ws\.css)$/.test(
          input.path,
        ))
    ) {
      if (input.path !== "/" && rawQueryString)
        return reply(400, "invalid_request");
      // The packaged /index.html (legacy React shell) has no route: never fall back to it.
      const asset = options.assets.get(
        input.path === "/" ? DEFAULT_PAGE : input.path,
      );
      if (!asset) return reply(404, "not_found");
      // The page itself is never kept. Its scripts and styles are kept but always revalidated: a
      // browser that has them sends If-None-Match and gets 304 and no body, about 1.1 MB less a load.
      // A new release changes the tag, so the next load after a deploy fetches the new files.
      const page = input.path === "/" || input.path.endsWith(".html");
      const matches = (headers["if-none-match"] ?? "")
        .split(",")
        .map((tag) => tag.trim().replace(/^W\//, ""))
        .includes(asset.etag);
      const common = {
        "cache-control": [page ? "no-store" : "no-cache"],
        "x-content-type-options": ["nosniff"],
        ...(page ? {} : { etag: [asset.etag] }),
      };
      if (!page && matches)
        return {
          statusCode: 304,
          multiValueHeaders: common,
          body: "",
          isBase64Encoded: false,
        };
      return {
        statusCode: 200,
        multiValueHeaders: { "content-type": [asset.mime], ...common },
        body: input.httpMethod === "HEAD" ? "" : asset.bytes.toString("base64"),
        isBase64Encoded: input.httpMethod !== "HEAD",
      };
    }
    if (
      !connector &&
      !/^(?:\/api\/|\/auth\/|\/(?:health|ready|version)$)/.test(input.path)
    )
      return reply(404, "not_found");
    const result = await invoke({
      version: "2.0",
      rawPath: input.path,
      rawQueryString,
      headers,
      cookies,
      body,
      isBase64Encoded: input.isBase64Encoded,
      requestContext: {
        http: { method: input.httpMethod, sourceIp: context.identity.sourceIp },
      },
    });
    const multiValueHeaders: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(result.headers))
      if (
        ![
          "content-length",
          "transfer-encoding",
          "connection",
          "set-cookie",
        ].includes(key)
      )
        multiValueHeaders[key] = [value];
    if (result.cookies?.length)
      multiValueHeaders["set-cookie"] = result.cookies;
    return {
      statusCode: result.statusCode,
      multiValueHeaders,
      body: result.body,
      isBase64Encoded: result.isBase64Encoded,
    };
  } catch {
    return reply(503, "service_unavailable");
  }
}
