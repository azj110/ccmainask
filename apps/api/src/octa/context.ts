import { AsyncLocalStorage } from "node:async_hooks";
import type express from "express";

/** Trusted Lambda context only: never populate from event fields or headers. */
export const invocationDeadline = new AsyncLocalStorage<number>();
/** Export-owned cancellation shared with its source, isolated per async request. */
export const exportWork = new AsyncLocalStorage<{
  deadline: number;
  signal: AbortSignal;
}>();

/** Request helpers shared by OCTA route modules; built once in createNonclinicalApp. */
export type OctaContext = {
  /** Restores the session or writes 401 and returns null. */
  session: (
    request: express.Request,
    response: express.Response,
  ) => Promise<{ principal: OctaPrincipal } | null>;
  /** Origin + x-aster-csrf check required on every mutation. */
  protectedMutation: (request: express.Request) => boolean;
  /** Wraps an async handler: any throw becomes 503 service_unavailable. */
  guarded: (handler: express.RequestHandler) => express.RequestHandler;
};

/** Minimal principal shape OCTA routes rely on (full type lives in @aster/contracts). */
export type OctaPrincipal = {
  userId: string;
  displayName: string;
  roleId: string;
  permissions: string[];
  scope: {
    authorizedUnits: { orgId: string; clusterId: string; unitId: string }[];
    admin: boolean;
    patientDetail: boolean;
    phiExport: boolean;
  };
};
