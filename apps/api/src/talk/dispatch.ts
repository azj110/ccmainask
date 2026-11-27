import { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import type express from "express";

class NullSocket extends Duplex {
  constructor() {
    super();
    Object.defineProperty(this, "remoteAddress", { value: "127.0.0.1" });
  }
  _read(): void {
    /* no request body */
  }
  _write(
    _chunk: unknown,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    callback();
  }
}

/**
 * Runs a GET through this same Express app, as the signed-in user, so every Claude answer goes
 * through the dashboard's own route: session, role, unit scope, page scope, COPC rule and audit.
 * The connector never reads a source itself.
 */
export function internalGet(
  app: express.Express,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const socket = new NullSocket();
    const request = new IncomingMessage(socket as unknown as Socket);
    request.complete = true;
    request.method = "GET";
    request.url = path;
    request.headers = { ...headers };
    request.rawHeaders = Object.entries(headers).flat();
    request.push(null);
    const response = new ServerResponse(request);
    response.assignSocket(socket as unknown as Socket);
    const chunks: Buffer[] = [];
    let settled = false;
    const take = (chunk: unknown) => {
      if (chunk === undefined || chunk === null || typeof chunk === "function")
        return;
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8"),
      );
    };
    response.write = ((chunk: unknown) => {
      take(chunk);
      return true;
    }) as typeof response.write;
    response.end = ((chunk?: unknown) => {
      take(chunk);
      if (!settled) {
        settled = true;
        const text = Buffer.concat(chunks).toString("utf8");
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON: keep the text */
        }
        resolve({ status: response.statusCode, body });
      }
      response.emit("finish");
      return response;
    }) as typeof response.end;
    (
      app as unknown as (
        q: IncomingMessage,
        s: ServerResponse,
        next: (error?: unknown) => void,
      ) => void
    )(request, response, (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve({ status: 404, body: null });
    });
  });
}
