import express from "express";
import { describe, expect, it, vi } from "vitest";
import {
  createNonclinicalLambdaHandler,
  type HttpApiV2Event,
} from "../src/nonclinical-lambda.js";

const origin = "https://admin.example.test";
const event = (changes: Partial<HttpApiV2Event> = {}): HttpApiV2Event => ({
  version: "2.0",
  rawPath: "/auth/login",
  rawQueryString: "next=a%2Fb&next=c",
  headers: {
    host: "admin.example.test",
    origin,
    "content-type": "application/json",
    "x-forwarded-for": "1.2.3.4",
  },
  cookies: ["aster_session=old", "theme=dark"],
  requestContext: { http: { method: "POST", sourceIp: "203.0.113.7" } },
  body: '{"username":"member","password":"example"}',
  isBase64Encoded: false,
  ...changes,
});

const appFactory = () => {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "16kb" }));
  app.post("/auth/login", (req, res) => {
    res.setHeader("Set-Cookie", [
      "aster_session=new; Path=/; HttpOnly; Secure; SameSite=Strict",
      "other=value; Path=/; Secure",
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      url: req.originalUrl,
      body: req.body,
      host: req.headers.host,
      origin: req.headers.origin,
      ip: req.ip,
      cookie: req.headers.cookie,
      forwarded: req.headers["x-forwarded-for"],
    });
  });
  app.get("/binary", (_req, res) => {
    res
      .type("application/octet-stream")
      .status(200)
      .send(Buffer.from([0, 255, 17]));
  });
  app.post("/auth/logout", (_req, res) => {
    res.setHeader(
      "Set-Cookie",
      "aster_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    );
    res.setHeader("Cache-Control", "no-store");
    res.status(204).send();
  });
  app.get("/failure", () => {
    throw new Error("credential-secret-stack");
  });
  app.get("/plain", (_req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": "4",
    });
    res.end("safe");
  });
  app.get("/latin1", (_req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=iso-8859-1",
      "Content-Length": "1",
    });
    res.end(Buffer.from([0xe9]));
  });
  app.get("/invalid-utf8", (_req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": "1",
    });
    res.end(Buffer.from([0xff]));
  });
  app.get("/utf8", (_req, res) => {
    const bytes = Buffer.from("café", "utf8");
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(bytes.length),
    });
    res.end(bytes);
  });
  app.get("/probe", (_req, res) => {
    res.type("text/plain").send("hello");
  });
  app.get("/short", (_req, res) => {
    res.writeHead(200, { "Content-Length": "5" });
    res.end("hi");
  });
  app.get("/continue", (_req, res) => {
    res.writeContinue();
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": "5",
    });
    res.end("hello");
  });
  app.get("/destroy-error", (_req, res) => {
    res.write("partial");
    res.destroy(new Error("credential-secret-stack"));
  });
  app.get("/partial-failure", (_req, res) => {
    res.write("partial");
    throw new Error("credential-secret-stack");
  });
  return app;
};

const handler = () =>
  createNonclinicalLambdaHandler(appFactory, {
    allowedHost: "admin.example.test",
  });
const getEvent = (rawPath: string): HttpApiV2Event =>
  event({
    rawPath,
    rawQueryString: "",
    body: undefined,
    requestContext: { http: { method: "GET", sourceIp: "203.0.113.7" } },
  });

describe("nonclinical HTTP API payload v2 bridge", () => {
  it("preserves path, raw query, decoded body, trusted source IP and independent secure Set-Cookies", async () => {
    const create = vi.fn(appFactory);
    const invoke = createNonclinicalLambdaHandler(create, {
      allowedHost: "admin.example.test",
    });
    const response = await invoke(event());
    expect(create).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(201);
    expect(response.cookies).toEqual([
      "aster_session=new; Path=/; HttpOnly; Secure; SameSite=Strict",
      "other=value; Path=/; Secure",
    ]);
    expect(response.headers?.["content-type"]).toMatch(/^application\/json/);
    expect(response.headers?.["cache-control"]).toBe("no-store");
    expect(response.headers?.["access-control-allow-origin"]).toBeUndefined();
    expect(response.isBase64Encoded).toBe(false);
    expect(JSON.parse(response.body)).toEqual({
      url: "/auth/login?next=a%2Fb&next=c",
      body: { username: "member", password: "example" },
      host: "admin.example.test",
      origin,
      ip: "203.0.113.7",
      cookie: "aster_session=old; theme=dark",
    });
    await invoke(event({ rawQueryString: "", cookies: [] }));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("decodes base64 JSON, returns binary as base64, and does not turn text into binary", async () => {
    const invoke = handler();
    const login = await invoke(
      event({
        body: Buffer.from('{"hello":true}').toString("base64"),
        isBase64Encoded: true,
      }),
    );
    expect(JSON.parse(login.body).body).toEqual({ hello: true });
    const binary = await invoke(
      event({
        rawPath: "/binary",
        rawQueryString: "",
        body: undefined,
        requestContext: { http: { method: "GET", sourceIp: "203.0.113.7" } },
      }),
    );
    expect(binary.body).toBe(Buffer.from([0, 255, 17]).toString("base64"));
    expect(binary.isBase64Encoded).toBe(true);
    expect(binary.headers?.["content-type"]).toMatch(
      /^application\/octet-stream/,
    );
  });

  it("rejects wrong host, oversize payload and malformed JSON before dispatch", async () => {
    const create = vi.fn(appFactory);
    const invoke = createNonclinicalLambdaHandler(create, {
      allowedHost: "admin.example.test",
    });
    expect(
      (await invoke(event({ headers: { host: "evil.example", origin } })))
        .statusCode,
    ).toBe(403);
    expect(
      (await invoke(event({ body: "x".repeat(16 * 1024 + 1) }))).statusCode,
    ).toBe(413);
    const invalid = await invoke(
      event({ body: '{"password":"credential-secret-stack",' }),
    );
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain("credential-secret-stack");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not expose thrown exceptions or credentials", async () => {
    const response = await handler()(
      event({
        rawPath: "/failure",
        body: undefined,
        requestContext: { http: { method: "GET", sourceIp: "203.0.113.7" } },
      }),
    );
    expect(response.statusCode).toBe(503);
    expect(response.body).toBe('{"error":"service_unavailable"}');
    expect(response.body).not.toContain("credential-secret-stack");
  });
  it("returns writeHead text/plain with charset as UTF-8, not base64", async () => {
    const response = await handler()(getEvent("/plain"));
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(response.body).toBe("safe");
    expect(response.isBase64Encoded).toBe(false);
  });
  it("base64-encodes non-UTF-8 charset bytes and malformed UTF-8 without changing Content-Length", async () => {
    const invoke = handler();
    for (const [path, charset, byte] of [
      ["/latin1", "iso-8859-1", 0xe9],
      ["/invalid-utf8", "utf-8", 0xff],
    ] as const) {
      const response = await invoke(getEvent(path));
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe(
        `text/plain; charset=${charset}`,
      );
      expect(response.headers["content-length"]).toBe("1");
      expect(response.isBase64Encoded).toBe(true);
      expect(response.body).toBe(Buffer.from([byte]).toString("base64"));
      expect(Buffer.from(response.body, "base64")).toEqual(Buffer.from([byte]));
    }
  });
  it("keeps valid multibyte UTF-8 text as plain text with its byte length", async () => {
    const response = await handler()(getEvent("/utf8"));
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-length"]).toBe("5");
    expect(response.body).toBe("café");
    expect(response.isBase64Encoded).toBe(false);
  });
  it("accepts HEAD's declared representation length without wire bytes, but checks GET length", async () => {
    const invoke = handler();
    const get = await invoke(getEvent("/probe"));
    expect(get.statusCode).toBe(200);
    expect(get.headers["content-length"]).toBe("5");
    expect(get.body).toBe("hello");
    expect(get.isBase64Encoded).toBe(false);

    const head = await invoke({
      ...getEvent("/probe"),
      requestContext: { http: { method: "HEAD", sourceIp: "203.0.113.7" } },
    });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe("5");
    expect(head.headers["content-type"]).toMatch(/^text\/plain/);
    expect(head.body).toBe("");
    expect(head.isBase64Encoded).toBe(false);

    const short = await invoke(getEvent("/short"));
    expect(short.statusCode).toBe(503);
    expect(short.body).toBe('{"error":"service_unavailable"}');
  });
  it("fails closed on interim HTTP headers rather than returning framed bytes", async () => {
    const response = await handler()(getEvent("/continue"));
    expect(response.statusCode).toBe(503);
    expect(response.body).toBe('{"error":"service_unavailable"}');
    expect(response.isBase64Encoded).toBe(false);
  });
  it("sanitizes socket destruction and thrown errors after a partial write, including parallel calls", async () => {
    const invoke = handler();
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        invoke(
          getEvent(
            index % 3 === 0
              ? "/destroy-error"
              : index % 3 === 1
                ? "/partial-failure"
                : "/plain",
          ),
        ),
      ),
    );
    for (const [index, response] of responses.entries()) {
      if (index % 3 === 2) {
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe("safe");
      } else {
        expect(response.statusCode).toBe(503);
        expect(response.body).toBe('{"error":"service_unavailable"}');
        expect(response.body).not.toContain("credential-secret-stack");
      }
    }
  });
  it("preserves logout's 204, no-store and expiration cookie", async () => {
    const response = await handler()(
      event({ rawPath: "/auth/logout", body: undefined }),
    );
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    expect(response.cookies).toEqual([
      "aster_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    ]);
    expect(response.headers["cache-control"]).toBe("no-store");
  });
  it("rejects missing source IP and conflicting Host casing", async () => {
    const invoke = handler();
    expect(
      (
        await invoke(
          event({
            requestContext: { http: { method: "POST", sourceIp: "untrusted" } },
          }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await invoke(
          event({
            headers: { host: "admin.example.test", Host: "evil.example" },
          }),
        )
      ).statusCode,
    ).toBe(400);
  });
});
