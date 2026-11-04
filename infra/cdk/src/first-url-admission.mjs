// CloudFront invokes handler and provides crypto via require, not Node's module API.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars */
import cf from "cloudfront";
const crypto = require("crypto");
const kvs = cf.kvs();
const HOST = "__FIRST_URL_CANONICAL_HOST__";

function deny(status) {
  const headers = { "cache-control": { value: "no-store" } };
  if (status === 401)
    headers["www-authenticate"] = { value: 'Basic realm="Aster UAT"' };
  return { statusCode: status, headers };
}
function single(entry) {
  return entry &&
    typeof entry.value === "string" &&
    !entry.multiValue &&
    !/[\r\n\0]/.test(entry.value)
    ? entry.value
    : null;
}
function equalDigest(a, b) {
  if (typeof b !== "string" || !/^[0-9a-f]{64}$/.test(b)) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function permitted(request) {
  const uri = request.uri;
  if (
    typeof uri !== "string" ||
    uri.length > 512 ||
    !/^\/[A-Za-z0-9/._-]*$/.test(uri) ||
    uri.includes("//") ||
    uri.split("/").some((s) => s === "." || s === "..")
  )
    return false;
  const method = request.method;
  const api = /^(?:api|auth|health|ready|version|m2)/i.test(uri.slice(1));
  if (!api) return method === "GET" && !uri.startsWith("/.");
  // The behavior is chosen before URI rewriting; never send an API alias to S3.
  if (
    uri === "/health" ||
    uri === "/ready" ||
    uri === "/version" ||
    uri === "/auth/session"
  )
    return method === "GET";
  if (
    uri === "/auth/login" ||
    uri === "/auth/activate" ||
    uri === "/auth/logout"
  )
    return method === "POST";
  if (/^\/api\/units\/[A-Za-z0-9_-]+\/operational-summary$/.test(uri))
    return method === "GET";
  if (/^\/api\/v1\/settings\/service-window\/[A-Za-z0-9_-]+$/.test(uri))
    return method === "GET" || method === "PUT";
  if (
    /^\/api\/v1\/settings\/service-window\/[A-Za-z0-9_-]+\/history(?:\/[1-9][0-9]*)?$/.test(
      uri,
    )
  )
    return method === "GET";
  return false;
}
function validQuery(request) {
  const qs = request.querystring;
  if (!qs || typeof qs !== "object" || Array.isArray(qs)) return false;
  const keys = Object.keys(qs);
  const summary = /^\/api\/units\/[A-Za-z0-9_-]+\/operational-summary$/.test(
    request.uri,
  );
  const scoped = /^\/api\/v1\/settings\/service-window\//.test(request.uri);
  if (
    !summary &&
    !scoped &&
    /^\/(?:api|auth|health|ready|version)/.test(request.uri)
  )
    return keys.length === 0;
  if (
    scoped &&
    (keys.length !== 2 ||
      !keys.includes("orgId") ||
      !keys.includes("clusterId"))
  )
    return false;
  if (
    summary &&
    (keys.length < 6 ||
      keys.length > 8 ||
      !["orgId", "clusterId", "period", "from", "to", "caseMix"].every((key) =>
        keys.includes(key),
      ) ||
      !keys.every((key) =>
        [
          "orgId",
          "clusterId",
          "period",
          "from",
          "to",
          "caseMix",
          "payorIds",
          "payorGroupIds",
        ].includes(key),
      ))
  )
    return false;
  if (!summary && !scoped && keys.length > 20) return false;
  if (summary || scoped) {
    if (
      !["orgId", "clusterId"].every(
        (key) =>
          single(qs[key]) !== null &&
          /^[A-Za-z0-9_-]{1,128}$/.test(qs[key].value),
      )
    )
      return false;
  }
  let length = 0;
  for (const key of keys) {
    const entry = qs[key];
    if (
      !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key) ||
      !entry ||
      typeof entry !== "object"
    )
      return false;
    const repeated = entry.multiValue;
    if (
      repeated !== undefined &&
      (!Array.isArray(repeated) ||
        repeated.length < 2 ||
        repeated.length > 16 ||
        !(summary ? ["payorIds", "payorGroupIds"].includes(key) : !scoped))
    )
      return false;
    const values = repeated === undefined ? [entry] : repeated;
    if (repeated !== undefined && entry.value !== values[0].value) return false;
    for (const value of values) {
      if (
        !value ||
        typeof value.value !== "string" ||
        value.value.length > 256 ||
        // eslint-disable-next-line no-control-regex
        /[\x00-\x1f\x7f]/.test(value.value)
      )
        return false;
      if (
        summary &&
        ["payorIds", "payorGroupIds"].includes(key) &&
        !/^[A-Za-z0-9_-]{1,128}$/.test(value.value)
      )
        return false;
      length += key.length + value.value.length;
    }
  }
  if (length > 2048) return false;
  if (
    summary &&
    (!["MTD", "QTD", "YTD", "CUSTOM"].includes(single(qs.period)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(single(qs.from)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(single(qs.to)) ||
      !["All", "Medical", "Surgical"].includes(single(qs.caseMix)))
  )
    return false;
  return true;
}
async function handler(event) {
  const request = event && event.request;
  const headers = request && request.headers;
  if (
    !request ||
    !headers ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(HOST) ||
    HOST.endsWith(".example") ||
    HOST.endsWith(".test") ||
    HOST.endsWith(".invalid")
  )
    return deny(403);
  if (single(headers.host) !== HOST) return deny(403);
  const auth = single(headers.authorization);
  if (!auth || auth.length > 128 || !/^Basic [A-Za-z0-9+/]+={0,2}$/.test(auth))
    return deny(401);
  try {
    const plain = atob(auth.slice(6));
    if (
      !/^aster-uat:[A-Za-z0-9_-]{43}$/.test(plain) ||
      btoa(plain) !== auth.slice(6)
    )
      return deny(401);
    const digest = crypto.createHash("sha256").update(auth).digest("hex");
    const active = await kvs.get("basic-sha256-active");
    const previous = await kvs.get("basic-sha256-previous");
    if (
      typeof active !== "string" ||
      !/^[0-9a-f]{64}$/.test(active) ||
      typeof previous !== "string" ||
      !/^[0-9a-f]{64}$/.test(previous)
    )
      return deny(403);
    const admitted =
      equalDigest(digest, active) | equalDigest(digest, previous);
    if (!admitted) return deny(401);
  } catch (_) {
    return deny(403);
  }
  if (!permitted(request) || !validQuery(request)) return deny(403);
  delete headers.authorization;
  for (const key of ["forwarded", "x-forwarded-for", "x-aster-viewer-ip"])
    delete headers[key];
  for (const key of Object.keys(headers))
    if (key.startsWith("x-forwarded-") && key !== "x-forwarded-proto")
      delete headers[key];
  if (!/^\/(?:api|auth|health|ready|version)/.test(request.uri))
    request.querystring = {};
  if (
    request.uri !== "/" &&
    !request.uri.includes(".") &&
    !/^(?:\/api|\/auth|\/health|\/ready|\/version)/.test(request.uri)
  )
    request.uri = "/index.html";
  return request;
}
