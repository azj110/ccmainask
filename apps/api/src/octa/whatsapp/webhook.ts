import type express from "express";

/**
 * Meta's webhook (PRD W1.3, W1.4). Built by lane wa-connector, which owns this file from here on:
 * GET verifies the subscription with the verify token; POST checks X-Hub-Signature-256 over the
 * raw body before reading anything. Until then both answer 501 and store nothing.
 */
const notBuilt: express.RequestHandler = (_req, res) =>
  void res.status(501).json({ error: "not_configured" });

export const webhook: {
  verify: express.RequestHandler;
  receive: express.RequestHandler;
} = { verify: notBuilt, receive: notBuilt };
