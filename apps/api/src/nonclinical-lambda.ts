import { requestWork, requestWait } from "@aster/runtime";
import { IncomingMessage, ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import { Duplex } from "node:stream";
import type { Express, ErrorRequestHandler } from "express";

/** The subset of API Gateway HTTP API payload v2 used at this trust boundary. */
export type HttpApiV2Event = {
  version: "2.0";
  rawPath: string;
  rawQueryString?: string;
  headers: Record<string, string | undefined>;
  cookies?: string[];
  body?: string;
  isBase64Encoded?: boolean;
  requestContext: { http: { method: string; sourceIp: string } };
};

export type HttpApiV2Response = {
  statusCode: number;
  headers: Record<string, string>;
  cookies?: string[];
  body: string;
  isBase64Encoded: boolean;
};

const MAX_BODY_BYTES = 16 * 1024;
const jsonResponse = (
  statusCode: number,
  error: string,
): HttpApiV2Response => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  },
  body: JSON.stringify({ error }),
  isBase64Encoded: false,
});

class MemorySocket extends Duplex {
  readonly chunks: Buffer[] = [];
  constructor(sourceIp: string) {
    super();
    Object.defineProperty(this, "remoteAddress", { value: sourceIp });
  }
  _read(): void {
    /* request body is fed directly to IncomingMessage */
  }
  _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }
}

function checkedBody(event: HttpApiV2Event): Buffer | null {
  const body = event.body ?? "";
  if (event.isBase64Encoded) {
    if (
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        body,
      )
    )
      return null;
    const decoded = Buffer.from(body, "base64");
    return decoded.length <= MAX_BODY_BYTES ? decoded : null;
  }
  const decoded = Buffer.from(body, "utf8");
  return decoded.length <= MAX_BODY_BYTES ? decoded : null;
}

/** Build once per warm Lambda environment; B1 supplies a configured Express app, never a listener. */
export function createNonclinicalLambdaHandler(
  createApp: () => Express,
  options: { allowedHost: string; apiGatewayHost?: string },
): (event: HttpApiV2Event) => Promise<HttpApiV2Response> {
  if (
    !options.allowedHost ||
    !/^[a-z0-9.-]+(?::[0-9]+)?$/.test(options.allowedHost)
  ) {
    throw new Error("A fixed allowedHost is required");
  }
  const app = createApp();
  const sanitizeErrors: ErrorRequestHandler = (
    _error,
    _request,
    response,
    _next,
  ) => {
    void _next; // Express recognizes error handlers by their four-argument signature.
    if (!response.headersSent)
      response.status(503).json({ error: "service_unavailable" });
    else response.destroy();
  };
  app.use(sanitizeErrors);

  return async (event) => {
    try {
      if (
        event.version !== "2.0" ||
        !isIP(event.requestContext?.http?.sourceIp)
      )
        return jsonResponse(400, "invalid_request");
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(event.headers ?? {})) {
        const key = name.toLowerCase();
        if (
          !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(key) ||
          typeof value !== "string" ||
          /[\r\n]/.test(value) ||
          (headers[key] !== undefined && headers[key] !== value)
        )
          return jsonResponse(400, "invalid_request");
        if (
          key === "forwarded" ||
          key.startsWith("x-forwarded-") ||
          key === "x-real-ip" ||
          key === "cookie" ||
          key === "content-length" ||
          key === "transfer-encoding" ||
          key === "connection"
        )
          continue;
        headers[key] = value;
      }
      if (
        headers.host !== options.allowedHost &&
        headers.host !== options.apiGatewayHost
      )
        return jsonResponse(403, "forbidden");
      if (
        !/^\/[\x21-\x7e]*$/.test(event.rawPath) ||
        event.rawPath.includes("?") ||
        (event.rawQueryString !== undefined &&
          /[\r\n#]/.test(event.rawQueryString)) ||
        !/^[A-Z]+$/.test(event.requestContext.http.method)
      )
        return jsonResponse(400, "invalid_request");
      if (
        event.cookies?.some(
          (cookie) =>
            /[\r\n;]/.test(cookie) || !/^[^=\s]+=[^\s]*$/.test(cookie),
        )
      )
        return jsonResponse(400, "invalid_request");
      if (event.cookies?.length) headers.cookie = event.cookies.join("; ");
      const body = checkedBody(event);
      if (body === null) return jsonResponse(413, "payload_too_large");
      if (event.body !== undefined)
        headers["content-length"] = String(body.length);
      else delete headers["content-length"];
      if (
        /^application\/(?:json|[^;]+\+json)(?:\s*;|\s*$)/i.test(
          headers["content-type"] ?? "",
        ) &&
        body.length
      ) {
        try {
          JSON.parse(body.toString("utf8"));
        } catch {
          return jsonResponse(400, "invalid_request");
        }
      }
      // API Gateway's headers are not a source of client identity. Express sees the
      // requestContext source IP as the socket peer and no caller-controlled proxy chain.
      const socket = new MemorySocket(event.requestContext.http.sourceIp);
      const request = new IncomingMessage(socket as unknown as Socket);
      // Synthetic request has no HTTP parser to mark completion; otherwise Node aborts
      // a body-bearing request before a 204 response can finish on the shared socket.
      request.complete = true;
      request.method = event.requestContext.http.method;
      request.url =
        event.rawPath +
        (event.rawQueryString ? `?${event.rawQueryString}` : "");
      request.headers = headers;
      request.rawHeaders = Object.entries(headers).flatMap(([name, value]) => [
        name,
        value,
      ]);
      const response = new ServerResponse(request);
      response.useChunkedEncodingByDefault = false;
      response.assignSocket(socket as unknown as Socket);
      const finished = new Promise<HttpApiV2Response>((resolve) => {
        const unavailable = () =>
          resolve(jsonResponse(503, "service_unavailable"));
        // destroy(error) emits on the socket, not necessarily on ServerResponse.
        // Keep this listener for the socket's lifetime, even after settlement.
        socket.on("error", unavailable);
        socket.once("close", () => {
          if (!response.writableFinished) unavailable();
        });
        response.once("finish", () => {
          const wire = Buffer.concat(socket.chunks);
          const separator = wire.indexOf("\r\n\r\n");
          if (separator < 0) {
            unavailable();
            return;
          }
          // Accept exactly one final HTTP/1.1 header block. In particular a
          // 100 Continue prefix must never leak the final headers as body data.
          const lines = wire
            .subarray(0, separator)
            .toString("latin1")
            .split("\r\n");
          const status = /^HTTP\/1\.1 ([0-9]{3}) [^\r\n]*$/.exec(
            lines.shift() ?? "",
          );
          if (
            !status ||
            Number(status[1]) !== response.statusCode ||
            response.statusCode < 200
          ) {
            unavailable();
            return;
          }
          const responseHeaders: Record<string, string> = {};
          let cookies: string[] | undefined;
          for (const line of lines) {
            const match =
              /^([A-Za-z0-9!#$%&'*+.^_`|~-]+):[ \t]*([^\r\n]*)$/.exec(line);
            if (!match) {
              unavailable();
              return;
            }
            const name = match[1].toLowerCase();
            const value = match[2].trim();
            if (name === "set-cookie") (cookies ??= []).push(value);
            else if (responseHeaders[name] !== undefined) {
              unavailable();
              return;
            } else if (name !== "connection" && name !== "date")
              responseHeaders[name] = value;
          }
          const bytes = wire.subarray(separator + 4);
          const length = responseHeaders["content-length"];
          const isHead = request.method === "HEAD";
          if (
            responseHeaders["transfer-encoding"] !== undefined ||
            (isHead && bytes.length !== 0) ||
            (length !== undefined &&
              (!/^(?:0|[1-9][0-9]*)$/.test(length) ||
                (!isHead && Number(length) !== bytes.length)))
          ) {
            unavailable();
            return;
          }
          // HEAD can advertise the GET representation length without emitting
          // any body; all other methods must match the unchunked wire length.
          const contentType = responseHeaders["content-type"] ?? "";
          const text =
            /^(?:text\/[^;\s]+|application\/(?:json|[^;\s]+\+json|javascript|xml|[^;\s]+\+xml))(?:\s*;|\s*$)/i.test(
              contentType,
            );
          const charsets = contentType
            .split(";")
            .slice(1)
            .filter((parameter) => /^\s*charset\b/i.test(parameter));
          const utf8Charset =
            charsets.length === 0 ||
            (charsets.length === 1 &&
              /^\s*charset\s*=\s*(?:utf-8|"utf-8")\s*$/i.test(charsets[0]));
          const decoded = bytes.toString("utf8");
          // API Gateway re-encodes a plain-string body as UTF-8. Only use one
          // when that round trip preserves every original wire byte.
          const binary =
            bytes.length > 0 &&
            (!text ||
              !utf8Charset ||
              !Buffer.from(decoded, "utf8").equals(bytes));
          resolve({
            statusCode: response.statusCode,
            headers: responseHeaders,
            ...(cookies ? { cookies } : {}),
            body: binary ? bytes.toString("base64") : decoded,
            isBase64Encoded: binary,
          });
        });
        response.once("close", () => {
          if (!response.writableFinished)
            resolve(jsonResponse(503, "service_unavailable"));
        });
      });
      const signal = requestWork.getStore()?.signal;
      const cancel = () => {
        response.destroy();
        socket.destroy();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      request.push(body);
      request.push(null);
      try {
        app(request, response);
      } catch {
        return jsonResponse(503, "service_unavailable");
      }
      try {
        return await requestWait(() => finished);
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    } catch {
      return jsonResponse(503, "service_unavailable");
    }
  };
}
