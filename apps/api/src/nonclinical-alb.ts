import type {
  HttpApiV2Event,
  HttpApiV2Response,
} from "./nonclinical-lambda.js";

/** ALB Lambda target with multi-value support enabled; no public invoke wiring here. */
type AlbResponse = {
  statusCode: number;
  multiValueHeaders: Record<string, string[]>;
  body: string;
  isBase64Encoded: boolean;
};
type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const token = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const pathPattern = /^\/[A-Za-z0-9/_-]*$/;
const scopedRoute =
  /^\/api\/(?:units\/[A-Za-z0-9_-]+\/operational-summary|v1\/settings\/service-window\/[A-Za-z0-9_-]+(?:\/history(?:\/[1-9][0-9]*)?)?)$/;
const summaryRoute = /^\/api\/units\/[A-Za-z0-9_-]+\/operational-summary$/;
const summaryKeys = new Set([
  "orgId",
  "clusterId",
  "period",
  "from",
  "to",
  "caseMix",
  "payorIds",
  "payorGroupIds",
]);
const summaryRequired = [
  "orgId",
  "clusterId",
  "period",
  "from",
  "to",
  "caseMix",
];
const summaryArrays = new Set(["payorIds", "payorGroupIds"]);
const settingsMutation =
  /^\/api\/v1\/settings\/service-window\/[A-Za-z0-9_-]+$/;
const getRoutes = new Set(["/health", "/version", "/ready", "/auth/session"]);
const postRoutes = new Set(["/auth/login", "/auth/activate", "/auth/logout"]);
const json = (statusCode: number, error: string): AlbResponse => ({
  statusCode,
  multiValueHeaders: {
    "content-type": ["application/json; charset=utf-8"],
    "cache-control": ["no-store"],
  },
  body: JSON.stringify({ error }),
  isBase64Encoded: false,
});
const invalid = () => json(400, "invalid_request");
const unavailable = () => json(503, "service_unavailable");

function headers(
  event: RecordValue,
  host: string,
): { values: Record<string, string>; cookies: string[] } | false | null {
  if (event.headers !== undefined || !object(event.multiValueHeaders))
    return null;
  const values: Record<string, string> = {};
  for (const [name, entries] of Object.entries(event.multiValueHeaders)) {
    const key = name.toLowerCase();
    if (
      !token.test(key) ||
      Object.hasOwn(values, key) ||
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      typeof entries[0] !== "string" ||
      /[\r\n\0]/.test(entries[0])
    )
      return null;
    values[key] = entries[0];
  }
  if (values.host !== host) return false;
  const cookies: string[] = [];
  if (values.cookie !== undefined) {
    const names = new Set<string>();
    for (const item of values.cookie.split(";")) {
      const part = item.trim();
      const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=([^;,\s]*)$/.exec(part);
      if (!match || names.has(match[1])) return null;
      names.add(match[1]);
      cookies.push(part);
    }
  }
  delete values.cookie;
  for (const key of Object.keys(values)) {
    if (
      key === "forwarded" ||
      key === "x-real-ip" ||
      key === "authorization" ||
      key.startsWith("x-forwarded-") ||
      key === "content-length" ||
      key === "transfer-encoding" ||
      key === "connection"
    )
      delete values[key];
  }
  return { values, cookies };
}

function query(
  event: RecordValue,
  route: "summary" | "settings" | "none",
): string | null {
  if (
    event.queryStringParameters !== undefined ||
    (event.multiValueQueryStringParameters !== undefined &&
      !object(event.multiValueQueryStringParameters))
  )
    return null;
  const values = event.multiValueQueryStringParameters ?? {};
  const keys = new Set<string>();
  const parts: string[] = [];
  let length = 0;
  for (const [name, entries] of Object.entries(values)) {
    if (
      !Array.isArray(entries) ||
      entries.length < 1 ||
      entries.length >
        (route === "summary" && summaryArrays.has(name) ? 16 : 1) ||
      !entries.every((entry) => typeof entry === "string")
    )
      return null;
    if (
      !/^[A-Za-z0-9_-]+$/.test(name) ||
      keys.has(name) ||
      (route === "summary" && !summaryKeys.has(name)) ||
      (route === "settings" && name !== "orgId" && name !== "clusterId") ||
      route === "none"
    )
      return null;
    keys.add(name);
    for (const entry of entries as string[]) {
      length += name.length + entry.length;
      if (
        length > 2048 ||
        entry.length > 256 ||
        (/^(?:orgId|clusterId|payorIds|payorGroupIds)$/.test(name) &&
          !/^[A-Za-z0-9_-]{1,128}$/.test(entry)) ||
        (name === "period" &&
          !["MTD", "QTD", "YTD", "CUSTOM"].includes(entry)) ||
        ((name === "from" || name === "to") &&
          !/^\d{4}-\d{2}-\d{2}$/.test(entry)) ||
        (name === "caseMix" && !["All", "Medical", "Surgical"].includes(entry))
      )
        return null;
      parts.push(`${name}=${entry}`);
    }
  }
  if (
    route === "summary"
      ? !summaryRequired.every((key) => keys.has(key))
      : route === "settings"
        ? keys.size !== 2 || !keys.has("orgId") || !keys.has("clusterId")
        : keys.size !== 0
  )
    return null;
  return parts.join("&");
}

function translate(response: HttpApiV2Response): AlbResponse {
  if (
    !object(response) ||
    !Number.isInteger(response.statusCode) ||
    response.statusCode < 200 ||
    response.statusCode > 599 ||
    !object(response.headers) ||
    typeof response.body !== "string" ||
    typeof response.isBase64Encoded !== "boolean"
  )
    return unavailable();
  const multiValueHeaders: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    const key = name.toLowerCase();
    if (
      !token.test(key) ||
      Object.hasOwn(multiValueHeaders, key) ||
      key === "set-cookie" ||
      typeof value !== "string" ||
      /[\r\n\0]/.test(value)
    )
      return unavailable();
    if (!["content-length", "transfer-encoding", "connection"].includes(key))
      multiValueHeaders[key] = [value];
  }
  if (multiValueHeaders["cache-control"]?.[0] !== "no-store")
    return unavailable();
  if (response.cookies !== undefined) {
    if (
      !Array.isArray(response.cookies) ||
      response.cookies.some(
        (cookie) =>
          typeof cookie !== "string" || !cookie || /[\r\n\0]/.test(cookie),
      )
    )
      return unavailable();
    if (response.cookies.length)
      multiValueHeaders["set-cookie"] = [...response.cookies];
  }
  const result = {
    statusCode: response.statusCode,
    multiValueHeaders,
    body: response.body,
    isBase64Encoded: response.isBase64Encoded,
  };
  return Buffer.byteLength(JSON.stringify(result)) <= 1024 * 1024
    ? result
    : unavailable();
}

/** Pure bridge around an explicitly supplied existing HTTP API v2 handler. */
export async function adaptAlb(
  input: unknown,
  invokeV2: (event: HttpApiV2Event) => Promise<HttpApiV2Response>,
  options: { targetGroupArn: string; host: string },
): Promise<AlbResponse> {
  try {
    if (
      !options.targetGroupArn ||
      !object(input) ||
      !object(input.requestContext) ||
      !object(input.requestContext.elb) ||
      input.requestContext.elb.targetGroupArn !== options.targetGroupArn
    )
      return json(403, "forbidden");
    if (!/^[a-z0-9.-]+$/.test(options.host)) return unavailable();
    const header = headers(input, options.host);
    if (header === false) return json(403, "forbidden");
    if (
      header === null ||
      typeof input.path !== "string" ||
      !pathPattern.test(input.path) ||
      input.path.includes("//") ||
      typeof input.httpMethod !== "string" ||
      !/^[A-Z]+$/.test(input.httpMethod)
    )
      return invalid();
    const scoped = scopedRoute.test(input.path);
    if (
      !(getRoutes.has(input.path) && input.httpMethod === "GET") &&
      !(postRoutes.has(input.path) && input.httpMethod === "POST") &&
      !(
        scoped &&
        (input.httpMethod === "GET" ||
          (input.httpMethod === "PUT" && settingsMutation.test(input.path)))
      )
    )
      return json(404, "not_found");
    const rawQueryString = query(
      input,
      summaryRoute.test(input.path) ? "summary" : scoped ? "settings" : "none",
    );
    if (
      rawQueryString === null ||
      typeof input.isBase64Encoded !== "boolean" ||
      (input.body !== undefined && typeof input.body !== "string")
    )
      return invalid();
    const body = input.body ?? "";
    if (
      input.isBase64Encoded &&
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        body,
      )
    )
      return invalid();
    if (
      Buffer.byteLength(
        Buffer.from(body, input.isBase64Encoded ? "base64" : "utf8"),
      ) >
      16 * 1024
    )
      return json(413, "payload_too_large");
    // ponytail: fixed GLOBAL socket peer is not a viewer identity; never use for per-client throttling.
    return translate(
      await invokeV2({
        version: "2.0",
        rawPath: input.path,
        rawQueryString,
        headers: header.values,
        cookies: header.cookies,
        body: input.body as string | undefined,
        isBase64Encoded: input.isBase64Encoded,
        requestContext: {
          http: { method: input.httpMethod, sourceIp: "0.0.0.0" },
        },
      }),
    );
  } catch {
    return unavailable();
  }
}
