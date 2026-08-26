import express from "express";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_RELEASE_ID: z.string().min(1).optional(),
  ALLOWED_ORIGIN: z.string().url().optional(),
});

export type ApiConfig = {
  env: "development" | "test" | "production";
  port: number;
  releaseId: string;
  allowedOrigin: string;
};

export function validateEnv(env: NodeJS.ProcessEnv): ApiConfig {
  const parsed = EnvSchema.parse(env);
  if (parsed.NODE_ENV === "production") {
    if (!parsed.APP_RELEASE_ID) {
      throw new Error("APP_RELEASE_ID is required in production");
    }
    if (!parsed.ALLOWED_ORIGIN) {
      throw new Error("ALLOWED_ORIGIN is required in production");
    }
  }

  return {
    env: parsed.NODE_ENV,
    port: parsed.PORT,
    releaseId: parsed.APP_RELEASE_ID ?? `local-${parsed.NODE_ENV}`,
    allowedOrigin: parsed.ALLOWED_ORIGIN ?? "http://localhost:5173",
  };
}

export function createApp(config: ApiConfig) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  app.get("/ready", (_request, response) => {
    // Dependency checks stay deferred until live downstream dependencies exist.
    response.status(200).json({ status: "ready" });
  });

  app.get("/version", (_request, response) => {
    response.status(200).json({
      name: "aster-command-center-api",
      releaseId: config.releaseId,
    });
  });

  return app;
}
