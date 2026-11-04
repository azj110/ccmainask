import type { OperationalSummaryResponse, Principal } from "@aster/contracts";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppScreen, createAppRuntime, type AppRuntime } from "./secure-app.js";
import { SHELL_AUTHORITY } from "./shell/authority.js";
import {
  REPORTS_SURFACE_EXPORT_IDS,
  REPORTS_SURFACE_REPORT_IDS,
} from "./shell/access.js";
import {
  createDefaultShellState,
  DEFAULT_HISTORY_STATE,
} from "./shell/url-state.js";
import type { ShellUrlState } from "./shell/types.js";

const REFERENCE_NOW = new Date("2026-08-27T00:00:00+05:30");
const REFERENCE_SHELL_STATE = createDefaultShellState(REFERENCE_NOW);

type FetchCall = {
  url: string;
  init: RequestInit | undefined;
};

function createPrincipal(overrides?: Partial<Principal>): Principal {
  return {
    userId: "user-unit",
    displayName: "Test Operator",
    roleId: "unit_operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [
        {
          orgId: SHELL_AUTHORITY.group.id,
          clusterId: "south",
          unitId: "HITECH",
        },
      ],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: false,
    },
    ...overrides,
  };
}

function createResponse(
  body: Record<string, unknown>,
  status = 200,
): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
      },
    }),
  );
}

function createSummaryResponse(
  overrides?: Partial<OperationalSummaryResponse>,
): OperationalSummaryResponse {
  const scope = overrides?.scope;
  const period = overrides?.period;
  const filtersApplied = overrides?.filtersApplied;
  const unitId = scope?.unitId ?? "HITECH";
  const clusterId = scope?.clusterId ?? "south";
  const orgId = scope?.orgId ?? SHELL_AUTHORITY.group.id;
  const from = period?.from ?? REFERENCE_SHELL_STATE.from;
  const to = period?.to ?? REFERENCE_SHELL_STATE.to;
  const preset = period?.preset ?? "MTD";
  const timezone = period?.timezone ?? "Asia/Kolkata";
  const payorIds = filtersApplied?.payorIds ?? [];
  const payorGroupIds = filtersApplied?.payorGroupIds ?? [];
  const caseMix = filtersApplied?.caseMix ?? "All";

  return {
    scope: {
      orgId,
      clusterId,
      unitId,
    },
    period: {
      preset,
      from,
      to,
      timezone,
    },
    filtersApplied: {
      payorIds,
      payorGroupIds,
      caseMix,
    },
    capabilities: {
      pet: "enabled",
    },
    metrics: [
      {
        metricId: "U1",
        metricVersion: "v1",
        scope: { level: "unit", scopeId: unitId },
        period: {
          preset,
          from,
          to,
          timezone,
        },
        filtersApplied: {
          payorIds,
          payorGroupIds,
          caseMix,
        },
        quality: { status: "current" },
        value: 14.5,
        numerator: 145,
        denominator: 1000,
      },
      {
        metricId: "U2",
        metricVersion: "v1",
        scope: { level: "unit", scopeId: unitId },
        period: {
          preset,
          from,
          to,
          timezone,
        },
        filtersApplied: {
          payorIds,
          payorGroupIds,
          caseMix,
        },
        quality: { status: "current" },
        value: 126,
        numerator: 126,
        denominator: 126,
      },
      {
        metricId: "U3",
        metricVersion: "v1",
        scope: { level: "unit", scopeId: unitId },
        period: {
          preset,
          from,
          to,
          timezone,
        },
        filtersApplied: {
          payorIds,
          payorGroupIds,
          caseMix,
        },
        quality: { status: "current" },
        value: 984,
        numerator: 984,
        denominator: 984,
      },
      {
        metricId: "U15",
        metricVersion: "v1",
        scope: { level: "unit", scopeId: unitId },
        period: {
          preset,
          from,
          to,
          timezone,
        },
        filtersApplied: {
          payorIds,
          payorGroupIds,
          caseMix,
        },
        quality: { status: "current" },
        value: 5.2,
        numerator: 52,
        denominator: 1000,
      },
    ],
    generatedAt: "2026-08-27T10:00:00.000Z",
    sourceStatus: "live",
    ...overrides,
  };
}

function createQueuedFetch(
  handlers: Array<(url: string, init?: RequestInit) => Promise<Response>>,
) {
  const calls: FetchCall[] = [];
  const fetchMock: typeof fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.startsWith("/api/v1/capabilities/pet/")) {
        // Existing summary tests default to governance unset; PET-focused tests provide their own viewer fixture.
        return createResponse({
          scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
          enabled: false,
        });
      }
      calls.push({ url, init });
      const handler = handlers.shift();

      if (!handler) {
        throw new Error(`Unexpected fetch: ${url}`);
      }

      return handler(url, init);
    },
  );

  return { calls, fetchMock };
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function renderApp(
  runtime: AppRuntime,
  shellState = REFERENCE_SHELL_STATE,
  authority = SHELL_AUTHORITY,
) {
  return renderToStaticMarkup(
    <AppScreen
      authority={authority}
      historyState={DEFAULT_HISTORY_STATE}
      runtimeSnapshot={runtime.getSnapshot()}
      shellState={shellState}
    />,
  );
}

async function flushMicrotasks() {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

describe("Aster secure operational summary app", () => {
  it("bootstraps 401, logs in, renders shell, and logs out to the login form", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => Promise.resolve(new Response(null, { status: 204 })),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(renderApp(runtime)).toContain("Sign in");
    expect(renderApp(runtime)).not.toContain("Dashboard views");

    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    await runtime.submitLogin();
    await flushMicrotasks();

    const htmlAfterLogin = renderApp(runtime);
    expect(htmlAfterLogin).toContain("Command Center");
    expect(htmlAfterLogin).toContain("Test Operator");
    expect(htmlAfterLogin).toContain("OP to IP %");
    expect(htmlAfterLogin).toContain("Admission Volume");

    await runtime.logout();

    const htmlAfterLogout = renderApp(runtime);
    expect(htmlAfterLogout).toContain("Sign in");
    expect(htmlAfterLogout).not.toContain("Dashboard views");
    expect(htmlAfterLogout).not.toContain("14.5");
  });

  it("clears protected state but warns when logout revocation returns a non-ok status", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => createResponse({ error: "redshift patient detail leaked" }, 503),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("14.5");

    await runtime.logout();

    const html = renderApp(runtime);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).toContain("Logout could not be confirmed. Sign in again.");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
    expect(html).not.toContain("redshift patient detail leaked");
  });

  it("clears protected state before a never-settling logout revocation request resolves", async () => {
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => new Promise<Response>(() => {}),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("Test Operator");
    expect(renderApp(runtime)).toContain("14.5");

    runtime.updatePassword("typed patient detail");
    void runtime.logout();

    const html = renderApp(runtime);
    expect(calls[2]?.url).toBe("/auth/logout");
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().login.password).toBe("");
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).toContain("Logout could not be confirmed. Sign in again.");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
    expect(html).not.toContain("typed patient detail");
  });

  it("clears protected state but warns when logout revocation returns non-204 2xx", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => createResponse({ status: "accepted" }, 202),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("14.5");

    await runtime.logout();

    const html = renderApp(runtime);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).toContain("Logout could not be confirmed. Sign in again.");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
  });

  it("clears protected state but warns when logout revocation has a transport failure", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => Promise.reject(new Error("network patient detail leaked")),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("14.5");

    await runtime.logout();

    const html = renderApp(runtime);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).toContain("Logout could not be confirmed. Sign in again.");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
    expect(html).not.toContain("network patient detail leaked");
  });

  it("does not restore an in-flight session check that resolves after logout", async () => {
    const session = deferredResponse();
    const logout = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => session.promise,
      () => logout.promise,
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    const bootstrap = runtime.bootstrapSession();
    await flushMicrotasks();

    void runtime.logout();
    await flushMicrotasks();
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();

    session.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await bootstrap;
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
  });

  it("does not restore an in-flight login that resolves after logout", async () => {
    const login = deferredResponse();
    const logout = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => login.promise,
      () => logout.promise,
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    const submit = runtime.submitLogin();
    await flushMicrotasks();

    const logoutOperation = runtime.logout();
    await flushMicrotasks();
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().login.password).toBe("");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await submit;
    await flushMicrotasks();
    logout.resolve(new Response(null, { status: 204 }));
    await logoutOperation;

    const html = renderApp(runtime);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
  });

  it("does not send a same-turn queued login after logout intent", async () => {
    const login = deferredResponse();
    const logout = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse({ error: "unauthenticated" }, 401);
        }

        if (url === "/auth/login") {
          return login.promise;
        }

        if (url === "/auth/logout") {
          return logout.promise;
        }

        if (url.includes("/api/units/HITECH/operational-summary")) {
          return createResponse(createSummaryResponse(), 200);
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");

    const submit = runtime.submitLogin();
    const logoutOperation = runtime.logout();
    await flushMicrotasks();
    const urlsBeforeSettling = calls.map((call) => call.url);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    logout.resolve(new Response(null, { status: 204 }));
    await submit;
    await logoutOperation;
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(urlsBeforeSettling).toEqual(["/auth/session", "/auth/logout"]);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().login.password).toBe("");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).not.toContain("Test Operator");
    expect(html).not.toContain("14.5");
  });

  it("sends logout only after the pending login response has settled", async () => {
    const login = deferredResponse();
    const logout = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => login.promise,
      () => logout.promise,
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    const submit = runtime.submitLogin();
    await flushMicrotasks();

    const logoutOperation = runtime.logout();
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
    ]);
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.password).toBe("");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await submit;
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    logout.resolve(new Response(null, { status: 204 }));
    await logoutOperation;

    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
    expect(runtime.getSnapshot().summary.status).toBe("idle");
  });

  it("blocks login while logout revocation is pending and unlocks after it settles", async () => {
    const logout = deferredResponse();
    const login = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => logout.promise,
      () => login.promise,
      () => createResponse(createSummaryResponse(), 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    const logoutOperation = runtime.logout();
    await flushMicrotasks();

    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    await runtime.submitLogin();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    logout.resolve(new Response(null, { status: 204 }));
    await logoutOperation;
    const submit = runtime.submitLogin();
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
      "/auth/login",
    ]);
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await submit;
  });

  it("returns the same pending logout operation for duplicate logout calls", async () => {
    const logout = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => logout.promise,
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();

    const firstLogout = runtime.logout();
    const secondLogout = runtime.logout();
    await flushMicrotasks();

    expect(secondLogout).toBe(firstLogout);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    logout.resolve(new Response(null, { status: 204 }));
    await firstLogout;
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
  });

  it("deduplicates repeated login submits while the login request is pending", async () => {
    const login = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => login.promise,
      () => createResponse(createSummaryResponse(), 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");

    const firstSubmit = runtime.submitLogin();
    const secondSubmit = runtime.submitLogin();
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
    ]);
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await firstSubmit;
    await secondSubmit;
  });

  it("keeps login blocked while a stale logout operation is pending", async () => {
    const firstLogout = deferredResponse();
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => firstLogout.promise,
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    const staleLogout = runtime.logout();
    await flushMicrotasks();

    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    const submit = runtime.submitLogin();
    await flushMicrotasks();

    await submit;
    await flushMicrotasks();

    firstLogout.resolve(new Response(null, { status: 204 }));
    await staleLogout;
    await flushMicrotasks();
    const unlockedSubmit = runtime.submitLogin();
    await flushMicrotasks();
    await unlockedSubmit;
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
      "/auth/login",
      expect.stringContaining("/api/units/HITECH/operational-summary"),
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("authenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().auth.principal?.displayName).toBe(
      "Test Operator",
    );
    expect(runtime.getSnapshot().summary.status).toBe("success");
    expect(html).toContain("Test Operator");
    expect(html).toContain("14.5");
  });

  it("serializes logout requested by the first synchronous login emit", async () => {
    const login = deferredResponse();
    const logout = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse({ error: "unauthenticated" }, 401);
        }

        if (url === "/auth/login") {
          return login.promise;
        }

        if (url === "/auth/logout") {
          return logout.promise;
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    let didRequestLogout = false;
    let reentrantLogout: Promise<void> | null = null;

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    runtime.subscribe(() => {
      const snapshot = runtime.getSnapshot();
      if (
        !didRequestLogout &&
        snapshot.auth.status === "unauthenticated" &&
        snapshot.auth.message === null &&
        snapshot.login.isSubmitting
      ) {
        didRequestLogout = true;
        reentrantLogout = runtime.logout();
      }
    });

    const submit = runtime.submitLogin();
    await flushMicrotasks();

    expect(didRequestLogout).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
    ]);
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.password).toBe("");

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await submit;
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/login",
      "/auth/logout",
    ]);

    logout.resolve(new Response(null, { status: 204 }));
    await reentrantLogout;

    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().auth.principal).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
  });

  it("deduplicates login and logout requested by the synchronous logout purge emit", async () => {
    const logout = deferredResponse();
    const login = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse({ error: "unauthenticated" }, 401);
        }

        if (url === "/auth/logout") {
          return logout.promise;
        }

        if (url === "/auth/login") {
          return login.promise;
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    let didReenter = false;
    let reentrantLogin: Promise<void> | null = null;
    let duplicateLogout: Promise<void> | null = null;

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    runtime.subscribe(() => {
      const snapshot = runtime.getSnapshot();
      if (!didReenter && snapshot.auth.message === "logout_unconfirmed") {
        didReenter = true;
        runtime.updatePassword("test passphrase only");
        reentrantLogin = runtime.submitLogin();
        duplicateLogout = runtime.logout();
      }
    });

    const firstLogout = runtime.logout();
    await flushMicrotasks();

    expect(didReenter).toBe(true);
    expect(duplicateLogout).toBe(firstLogout);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    logout.resolve(new Response(null, { status: 204 }));
    await firstLogout;
    await duplicateLogout;
    await reentrantLogin;

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
  });

  it("allows a login chained from duplicate logout after logout cleanup", async () => {
    const logout = deferredResponse();
    const login = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse({ error: "unauthenticated" }, 401);
        }

        if (url === "/auth/logout") {
          return logout.promise;
        }

        if (url === "/auth/login") {
          return login.promise;
        }

        if (url.includes("/api/units/HITECH/operational-summary")) {
          return createResponse(createSummaryResponse(), 200);
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    let didReenter = false;
    let duplicateLogout: Promise<void> | null = null;
    let chainedLogin: Promise<void> | null = null;

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unit.operator");
    runtime.updatePassword("test passphrase only");
    runtime.subscribe(() => {
      const snapshot = runtime.getSnapshot();
      if (!didReenter && snapshot.auth.message === "logout_unconfirmed") {
        didReenter = true;
        duplicateLogout = runtime.logout();
        chainedLogin = duplicateLogout.then(() => {
          runtime.updatePassword("test passphrase only");
          return runtime.submitLogin();
        });
      }
    });

    const firstLogout = runtime.logout();
    await flushMicrotasks();

    expect(didReenter).toBe(true);
    expect(duplicateLogout).toBe(firstLogout);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);

    logout.resolve(new Response(null, { status: 204 }));
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
      "/auth/login",
    ]);

    login.resolve(
      new Response(JSON.stringify({ principal: createPrincipal() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await firstLogout;
    await duplicateLogout;
    await chainedLogin;
    await flushMicrotasks();

    const urls = calls.map((call) => call.url);
    expect(urls).toEqual([
      "/auth/session",
      "/auth/logout",
      "/auth/login",
      "/api/v1/capabilities/pet/HITECH?orgId=aster-india&clusterId=south",
      expect.stringContaining("/api/units/HITECH/operational-summary"),
    ]);
    expect(urls.filter((url) => url === "/auth/login")).toHaveLength(1);
    expect(runtime.getSnapshot().auth.status).toBe("authenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
  });

  it("refuses bootstrap requested by the synchronous logout purge emit", async () => {
    const logout = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse({ error: "unauthenticated" }, 401);
        }

        if (url === "/auth/logout") {
          return logout.promise;
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    let didBootstrap = false;
    let reentrantBootstrap: Promise<void> | null = null;

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.subscribe(() => {
      const snapshot = runtime.getSnapshot();
      if (!didBootstrap && snapshot.auth.message === "logout_unconfirmed") {
        didBootstrap = true;
        reentrantBootstrap = runtime.bootstrapSession();
      }
    });

    const logoutOperation = runtime.logout();
    await flushMicrotasks();

    expect(didBootstrap).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("logout_unconfirmed");
    expect(runtime.getSnapshot().login.isSubmitting).toBe(true);

    logout.resolve(new Response(null, { status: 204 }));
    await logoutOperation;
    await reentrantBootstrap;
    await flushMicrotasks();

    expect(calls.map((call) => call.url)).toEqual([
      "/auth/session",
      "/auth/logout",
    ]);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBeNull();
    expect(runtime.getSnapshot().login.isSubmitting).toBe(false);
  });

  it("does not discard mutation cleanup through a rejecting finally child", () => {
    const source = readFileSync(new URL("./secure-app.tsx", import.meta.url), {
      encoding: "utf8",
    });

    expect(source).not.toMatch(/void\s+\w+Mutation\.finally\(/);
  });

  it("shows a generic login failure and clears the password field", async () => {
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
      () => createResponse({ error: "invalid_credentials" }, 401),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    runtime.updateUsername("unknown.user");
    runtime.updatePassword("wrong-secret");

    await runtime.submitLogin();

    expect(runtime.getSnapshot().auth.message).toBe("invalid_credentials");
    expect(runtime.getSnapshot().login.password).toBe("");
    expect(runtime.getSnapshot().login.username).toBe("unknown.user");
    expect(calls[1]?.url).toBe("/auth/login");
    expect(String(calls[1]?.init?.body ?? "")).not.toContain("unknown.user?");
    expect(calls[1]?.url).not.toContain("password");
    expect(renderApp(runtime)).toContain(
      "Unable to sign in with the provided credentials.",
    );
  });

  it("does not fetch protected data before authentication succeeds", async () => {
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ error: "unauthenticated" }, 401),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/auth/session");
    expect(renderApp(runtime)).not.toContain("Admission Volume");
  });

  it.each([
    [
      "missing dashboard.read permission",
      createPrincipal({ permissions: ["report.read"] }),
    ],
    [
      "mismatched authorized tuple",
      createPrincipal({
        scope: {
          ...createPrincipal().scope,
          authorizedUnits: [
            {
              orgId: SHELL_AUTHORITY.group.id,
              clusterId: "north",
              unitId: "DELHI",
            },
          ],
        },
      }),
    ],
  ])(
    "fails closed for %s without fetching the summary",
    async (_, principal) => {
      const { fetchMock, calls } = createQueuedFetch([
        () => createResponse({ principal }, 200),
        () => createResponse({ principal }, 200),
      ]);
      const runtime = createAppRuntime({
        authority: SHELL_AUTHORITY,
        fetch: fetchMock,
      });

      runtime.reconcile(REFERENCE_SHELL_STATE);
      await runtime.bootstrapSession();

      expect(calls.map((call) => call.url)).toEqual(["/auth/session"]);
      expect(runtime.getSnapshot().summary.status).toBe("forbidden");
      expect(renderApp(runtime)).toContain(
        "You do not have access to this unit.",
      );
    },
  );

  it("does not apply hidden case mix on Overview while serializing supported payor filters", async () => {
    const shellState: ShellUrlState = {
      ...REFERENCE_SHELL_STATE,
      comparison: "qoq",
      basis: "op",
      payorIds: ["payor-a", "payor-b"],
      payorGroupIds: ["group-a", "group-b"],
      caseMix: "medical",
    };
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(shellState);
    await runtime.bootstrapSession();

    const request = calls.find((call) =>
      call.url.startsWith("/api/units/HITECH/operational-summary?"),
    );

    expect(request).toBeDefined();
    const url = new URL(`https://aster.local${request?.url ?? ""}`);
    expect(url.searchParams.get("orgId")).toBe(SHELL_AUTHORITY.group.id);
    expect(url.searchParams.get("clusterId")).toBe("south");
    expect(url.searchParams.get("period")).toBe("MTD");
    expect(url.searchParams.getAll("payorIds")).toEqual(["payor-a", "payor-b"]);
    expect(url.searchParams.getAll("payorGroupIds")).toEqual([
      "group-a",
      "group-b",
    ]);
    expect(url.searchParams.get("caseMix")).toBe("Medical");
    expect(url.searchParams.has("comparison")).toBe(false);
    expect(url.searchParams.has("basis")).toBe(false);
    expect(url.toString()).not.toMatch(/patient|mrn|uhid|password/i);
  });

  it("does not fetch the protected summary after authentication on unavailable non-overview routes", async () => {
    const { fetchMock, calls } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile({
      ...REFERENCE_SHELL_STATE,
      view: "pipeline",
      filterPayor: "ehs",
      filterLeadAge: "8-14-days",
      filterChallenge: "awaiting-tpa-approvals",
    });
    await runtime.bootstrapSession();

    expect(calls.map((call) => call.url)).toEqual(["/auth/session"]);
    expect(runtime.getSnapshot().summary.status).toBe("idle");
  });

  it("renders a validated operational summary using only server values", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () =>
        createResponse(
          createSummaryResponse({
            generatedAt: "2026-08-27T12:00:00.000Z",
          }),
          200,
        ),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(html).toContain("Operational Summary");
    expect(html).toContain("14.5");
    expect(html).toContain("126");
    expect(html).toContain("984");
    expect(html).not.toContain("5.2");
    expect(html).toContain("Generated");
    expect(html).toContain("Target");
    // ponytail: synthetic sandbox targets replace "Not configured".
    expect(html).toContain("16.0%");
  });

  it("derives the overview masthead window from the live payload and renders unsupported controls as unavailable", () => {
    const html = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal: createPrincipal(),
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "success",
            response: createSummaryResponse({
              period: {
                preset: "MTD",
                from: "2026-08-01",
                to: "2026-08-27",
                timezone: "Asia/Kolkata",
              },
            }),
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          from: "2026-06-01",
          to: "2026-06-30",
          basis: "op",
          comparison: "qoq",
        }}
      />,
    );

    expect(html).toContain("1 Aug - 27 Aug 2026");
    expect(html).not.toContain("1-4 Jul 2026");
    expect(html).toContain("Unavailable in live overview");
  });

  it("renders authenticated non-overview shell content when the summary override is not applicable", () => {
    const html = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal: createPrincipal(),
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          view: "compliance",
        }}
      />,
    );

    expect(html).toContain("Prescription Capture Compliance");
    expect(html).toContain("Detailed Compliance Report");
    expect(html).toContain(
      "Sandbox department and doctor masters (synthetic demo data).",
    );
    expect(html).not.toContain("Operational Summary");
    expect(html).toContain("All departments");
    expect(html).not.toContain("Medicine");
    expect(html).toContain('aria-label="Doctor availability"');
  });

  it("renders authenticated reports and settings views without fetching or exposing governed writes", () => {
    const entitledPrincipal = createPrincipal({
      permissions: [
        "dashboard.read",
        "report.read",
        "export.run",
        "admin.write",
      ],
      scope: {
        ...createPrincipal().scope,
        reportIds: [...REPORTS_SURFACE_REPORT_IDS],
        exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        admin: true,
      },
    });
    const reportsHtml = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal: entitledPrincipal,
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          view: "reports",
        }}
      />,
    );
    const settingsHtml = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal: entitledPrincipal,
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          view: "settings",
        }}
      />,
    );

    expect(reportsHtml).toContain("Custom Report Builder");
    expect(reportsHtml).toContain("Governed persistence unavailable");
    expect(reportsHtml).not.toContain("Operational Summary");
    expect(settingsHtml).toContain("Access control");
    expect(settingsHtml).toContain("Loading approved window");
    expect(settingsHtml).toContain("Governed persistence unavailable");
    expect(settingsHtml).not.toContain("Apply &amp; re-run engine");
  });

  it("fails closed for hidden reports and settings routes when the principal lacks entitlements", () => {
    const html = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal: createPrincipal(),
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          view: "settings",
          scopeLevel: "doctor",
          cluster: "north",
          unit: "DELHI",
          doctor: "foreign-doctor",
        }}
      />,
    );

    expect(html).toContain("Command Center");
    expect(html).not.toContain(">Reports<");
    expect(html).not.toContain(">Settings<");
    expect(html).not.toContain("foreign-doctor");
    expect(html).not.toContain("North Cluster");
  });

  it.each([
    [
      "missing report.read",
      createPrincipal({
        permissions: ["dashboard.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "missing export.run",
      createPrincipal({
        permissions: ["dashboard.read", "report.read"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "wrong report ID",
      createPrincipal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: ["unknown-report"],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "wrong export ID",
      createPrincipal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: ["unknown-export"],
        },
      }),
    ],
  ])("rejects direct reports URLs for %s", (_, principal) => {
    const html = renderToStaticMarkup(
      <AppScreen
        authority={SHELL_AUTHORITY}
        historyState={DEFAULT_HISTORY_STATE}
        runtimeSnapshot={{
          auth: {
            status: "authenticated",
            message: null,
            principal,
          },
          login: {
            username: "",
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        }}
        shellState={{
          ...REFERENCE_SHELL_STATE,
          view: "reports",
        }}
      />,
    );

    expect(html).toContain("Command Center");
    expect(html).not.toContain(">Reports<");
    expect(html).not.toContain("Custom Report Builder");
  });

  it("rejects invalid extra-field responses instead of rendering them", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () =>
        createResponse({
          ...createSummaryResponse(),
          patientId: "pt-123",
        }),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(runtime.getSnapshot().summary.status).toBe("error");
    expect(html).toContain("Summary data is unavailable right now.");
    expect(html).not.toContain("pt-123");
    expect(html).not.toContain("14.5");
  });

  it("renders PET only after an exact authorized viewer approval", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal() });
      if (url.includes("/capabilities/pet/"))
        return createResponse({
          scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
          enabled: true,
        });
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(calls.filter((url) => url.includes("/capabilities/pet/"))).toEqual([
      "/api/v1/capabilities/pet/HITECH?orgId=aster-india&clusterId=south",
    ]);
    expect(renderApp(runtime)).toContain("OP to PET %");
    const conversionState = {
      ...REFERENCE_SHELL_STATE,
      view: "conversion" as const,
    };
    await runtime.reconcile(conversionState);
    await flushMicrotasks();
    expect(renderApp(runtime, conversionState)).toContain(
      "Conversion - PET-CT",
    );
  });

  it.each([
    [
      "unset",
      {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        enabled: false,
      },
      200,
    ],
    [
      "mismatched unit",
      {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "KOCHI" },
        enabled: true,
      },
      200,
    ],
    [
      "invalid boolean",
      {
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        enabled: "true",
      },
      200,
    ],
    ["provider failure", { error: "unavailable" }, 503],
  ])("keeps PET hidden on %s viewer response", async (_, payload, status) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal() });
      if (url.includes("/capabilities/pet/"))
        return createResponse(payload, status);
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).not.toContain("OP to PET %");
  });

  it("limits group and cluster PET to approved catalog tuples without exposing an aggregate metric", async () => {
    const scope = {
      ...createPrincipal().scope,
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        { orgId: "aster-india", clusterId: "north", unitId: "DELHI" },
        { orgId: "wrong-org", clusterId: "south", unitId: "KOCHI" },
      ],
    };
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal({ scope }) });
      if (url.includes("/capabilities/pet/")) {
        const unitId = url.includes("/DELHI?") ? "DELHI" : "HITECH";
        return createResponse({
          scope: {
            orgId: "aster-india",
            clusterId: unitId === "DELHI" ? "north" : "south",
            unitId,
          },
          enabled: unitId === "DELHI",
        });
      }
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    const group = {
      ...REFERENCE_SHELL_STATE,
      scopeLevel: "group" as const,
      cluster: null,
      unit: null,
      view: "conversion" as const,
    };
    await runtime.reconcile(group);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(
      urls.filter((url) => url.includes("/capabilities/pet/")).sort(),
    ).toEqual([
      "/api/v1/capabilities/pet/DELHI?orgId=aster-india&clusterId=north",
      "/api/v1/capabilities/pet/HITECH?orgId=aster-india&clusterId=south",
    ]);
    expect(renderApp(runtime, group)).toContain("Conversion - PET-CT");
    const south = {
      ...group,
      scopeLevel: "cluster" as const,
      cluster: "south",
    };
    await runtime.reconcile(south);
    await flushMicrotasks();
    expect(renderApp(runtime, south)).not.toContain("Conversion - PET-CT");
    const north = { ...south, cluster: "north" };
    await runtime.reconcile(north);
    await flushMicrotasks();
    expect(renderApp(runtime, north)).toContain("Conversion - PET-CT");
    expect(
      renderApp(runtime, {
        ...REFERENCE_SHELL_STATE,
        scopeLevel: "group",
        cluster: null,
        unit: null,
      }),
    ).not.toContain("OP to PET %");
  });

  it("keeps PET approvals isolated for duplicate unit IDs in different clusters", async () => {
    const northUnit = {
      ...SHELL_AUTHORITY.clusters
        .find((cluster) => cluster.id === "south")!
        .units.find((unit) => unit.id === "HITECH")!,
      clusterId: "north",
    };
    const authority = {
      ...SHELL_AUTHORITY,
      clusters: SHELL_AUTHORITY.clusters.map((cluster) =>
        cluster.id === "north"
          ? { ...cluster, units: [...cluster.units, northUnit] }
          : cluster,
      ),
    };
    const scope = {
      ...createPrincipal().scope,
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        { orgId: "aster-india", clusterId: "north", unitId: "HITECH" },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal({ scope }) });
      if (url.includes("/capabilities/pet/HITECH?")) {
        const north = url.includes("clusterId=north");
        return createResponse({
          scope: {
            orgId: "aster-india",
            clusterId: north ? "north" : "south",
            unitId: "HITECH",
          },
          enabled: north,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({ authority, fetch: fetchMock });
    const group = {
      ...REFERENCE_SHELL_STATE,
      scopeLevel: "group" as const,
      cluster: null,
      unit: null,
      view: "conversion" as const,
    };
    await runtime.reconcile(group);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime, group, authority)).toContain("<b>1 eligible</b>");
    const south = {
      ...group,
      scopeLevel: "cluster" as const,
      cluster: "south",
    };
    await runtime.reconcile(south);
    await flushMicrotasks();
    expect(renderApp(runtime, south, authority)).not.toContain(
      "Conversion - PET-CT",
    );
    const north = { ...south, cluster: "north" };
    await runtime.reconcile(north);
    await flushMicrotasks();
    expect(renderApp(runtime, north, authority)).toContain(
      "Conversion - PET-CT",
    );
  });

  it("drops old approvals immediately on scope switch, revocation, and sign-out", async () => {
    const pending = deferredResponse();
    let enabled = true;
    const scope = {
      ...createPrincipal().scope,
      authorizedUnits: [
        { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        { orgId: "aster-india", clusterId: "south", unitId: "KOCHI" },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal({ scope }) });
      if (url === "/auth/logout") return new Response(null, { status: 204 });
      if (url.includes("/capabilities/pet/KOCHI")) return pending.promise;
      if (url.includes("/capabilities/pet/HITECH"))
        return createResponse({
          scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
          enabled,
        });
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("OP to PET %");
    const kochi = { ...REFERENCE_SHELL_STATE, unit: "KOCHI" };
    void runtime.reconcile(kochi);
    expect(renderApp(runtime, kochi)).not.toContain("OP to PET %");
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await flushMicrotasks();
    pending.resolve(
      await createResponse({
        scope: { orgId: "aster-india", clusterId: "south", unitId: "KOCHI" },
        enabled: true,
      }),
    );
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("OP to PET %");
    enabled = false;
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    expect(renderApp(runtime)).not.toContain("OP to PET %");
    await runtime.logout();
    expect(renderApp(runtime)).not.toContain("OP to PET %");
  });

  it("refreshes after Settings and fails closed before a delayed viewer response", async () => {
    let enabled = true;
    const pending = deferredResponse();
    const admin = createPrincipal({
      permissions: ["dashboard.read", "admin.write"],
      scope: { ...createPrincipal().scope, admin: true },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session") return createResponse({ principal: admin });
      if (url.includes("/capabilities/pet/"))
        return enabled
          ? createResponse({
              scope: {
                orgId: "aster-india",
                clusterId: "south",
                unitId: "HITECH",
              },
              enabled: true,
            })
          : pending.promise;
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("OP to PET %");
    const settings = { ...REFERENCE_SHELL_STATE, view: "settings" as const };
    await runtime.reconcile(settings);
    enabled = false;
    const conversion = { ...settings, view: "conversion" as const };
    void runtime.reconcile(conversion);
    expect(renderApp(runtime, conversion)).not.toContain("Conversion - PET-CT");
    pending.resolve(
      await createResponse({
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        enabled: false,
      }),
    );
    await flushMicrotasks();
    expect(renderApp(runtime, conversion)).not.toContain("Conversion - PET-CT");
  });

  it.each(["pending", "503"] as const)(
    "expires immediately on one group viewer 401 even when a sibling is %s",
    async (sibling) => {
      const delayed = deferredResponse();
      const scope = {
        ...createPrincipal().scope,
        authorizedUnits: [
          { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
          { orgId: "aster-india", clusterId: "south", unitId: "KOCHI" },
        ],
      };
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/auth/session")
          return createResponse({ principal: createPrincipal({ scope }) });
        if (url.includes("/capabilities/pet/HITECH?"))
          return createResponse({ error: "unauthenticated" }, 401);
        if (url.includes("/capabilities/pet/KOCHI?"))
          return sibling === "503"
            ? createResponse({ error: "unavailable" }, 503)
            : delayed.promise;
        throw new Error(`Unexpected fetch: ${url}`);
      });
      const runtime = createAppRuntime({
        authority: SHELL_AUTHORITY,
        fetch: fetchMock,
      });
      const group = {
        ...REFERENCE_SHELL_STATE,
        scopeLevel: "group" as const,
        cluster: null,
        unit: null,
        view: "conversion" as const,
      };
      await runtime.reconcile(group);
      await runtime.bootstrapSession();
      await flushMicrotasks();
      expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
      expect(runtime.getSnapshot().pet?.status).toBe("idle");
      delayed.resolve(
        await createResponse({
          scope: { orgId: "aster-india", clusterId: "south", unitId: "KOCHI" },
          enabled: true,
        }),
      );
      await flushMicrotasks();
      expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    },
  );

  it("expires the session on viewer 401 without retaining PET", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session")
        return createResponse({ principal: createPrincipal() });
      if (url.includes("/capabilities/pet/"))
        return createResponse({ error: "unauthenticated" }, 401);
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(renderApp(runtime)).not.toContain("OP to PET %");
  });

  it("clears PET on principal session recheck before the new viewer response", async () => {
    const delayed = deferredResponse();
    let sessions = 0;
    let viewers = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session")
        return createResponse({
          principal: createPrincipal({ userId: `viewer-${++sessions}` }),
        });
      if (url.includes("/capabilities/pet/"))
        return ++viewers === 1
          ? createResponse({
              scope: {
                orgId: "aster-india",
                clusterId: "south",
                unitId: "HITECH",
              },
              enabled: true,
            })
          : delayed.promise;
      if (url.includes("/operational-summary"))
        return createResponse(createSummaryResponse());
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    await runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    expect(renderApp(runtime)).toContain("OP to PET %");
    const recheck = runtime.bootstrapSession();
    expect(runtime.getSnapshot().pet?.status).toBe("idle");
    await recheck;
    expect(renderApp(runtime)).not.toContain("OP to PET %");
    delayed.resolve(
      await createResponse({
        scope: { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
        enabled: false,
      }),
    );
    await flushMicrotasks();
    expect(renderApp(runtime)).not.toContain("OP to PET %");
  });

  it("hides PET metric even when a summary claims eligibility but governance has not approved the unit", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });
    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();
    const html = renderApp(runtime);
    expect(runtime.getSnapshot().summary.status).toBe("success");
    expect(html).toContain("Operational Summary");
    expect(html).not.toContain("OP to PET %");
  });

  it("renders safe quality copy without exposing raw server reasons", async () => {
    const maliciousReason =
      "admission_feed_missing MRN-445566 patient Jane Doe oncology";
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () =>
        createResponse(
          createSummaryResponse({
            capabilities: { pet: "not_eligible" },
            metrics: [
              createSummaryResponse().metrics[0],
              {
                ...createSummaryResponse().metrics[1],
                quality: {
                  status: "unavailable",
                  reason: maliciousReason,
                },
                value: null,
                numerator: null,
                denominator: null,
              },
              {
                ...createSummaryResponse().metrics[2],
                quality: {
                  status: "partial",
                  reason: maliciousReason,
                },
              },
              {
                ...createSummaryResponse().metrics[3],
                quality: {
                  status: "unavailable",
                  reason: maliciousReason,
                },
                value: null,
                numerator: null,
                denominator: null,
              },
            ],
          }),
        ),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    await flushMicrotasks();

    const html = renderApp(runtime);
    expect(html).toContain("Unavailable");
    expect(html).toContain("Source unavailable");
    expect(html).toContain("Partially available");
    expect(html).not.toContain("PET is not eligible for this unit.");
    expect(html).not.toContain("admission_feed_missing");
    expect(html).not.toContain(maliciousReason);
  });

  it("clears protected metrics and returns to login on summary session expiry", async () => {
    const { fetchMock } = createQueuedFetch([
      () => createResponse({ principal: createPrincipal() }, 200),
      () => createResponse(createSummaryResponse(), 200),
      () => createResponse({ error: "unauthenticated" }, 401),
    ]);
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    await runtime.bootstrapSession();
    expect(renderApp(runtime)).toContain("14.5");

    await runtime.reconcile({
      ...REFERENCE_SHELL_STATE,
      to: "2026-08-28",
    });

    const html = renderApp(runtime);
    expect(runtime.getSnapshot().auth.status).toBe("unauthenticated");
    expect(runtime.getSnapshot().auth.message).toBe("session_expired");
    expect(runtime.getSnapshot().summary.status).toBe("idle");
    expect(html).toContain("Your session expired. Sign in again.");
    expect(html).not.toContain("14.5");
  });

  it("prevents a stale summary response from overwriting a newer scope", async () => {
    const first = deferredResponse();
    const second = deferredResponse();
    const calls: FetchCall[] = [];
    const fetchMock: typeof fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        calls.push({ url, init });

        if (url === "/auth/session") {
          return createResponse(
            {
              principal: createPrincipal({
                scope: {
                  ...createPrincipal().scope,
                  authorizedUnits: [
                    {
                      orgId: SHELL_AUTHORITY.group.id,
                      clusterId: "south",
                      unitId: "HITECH",
                    },
                    {
                      orgId: SHELL_AUTHORITY.group.id,
                      clusterId: "north",
                      unitId: "DELHI",
                    },
                  ],
                },
              }),
            },
            200,
          );
        }

        if (url.includes("/api/units/HITECH/operational-summary")) {
          return first.promise;
        }

        if (url.includes("/api/units/DELHI/operational-summary")) {
          return second.promise;
        }

        throw new Error(`Unexpected fetch ${url}`);
      },
    );
    const runtime = createAppRuntime({
      authority: SHELL_AUTHORITY,
      fetch: fetchMock,
    });

    runtime.reconcile(REFERENCE_SHELL_STATE);
    const bootstrap = runtime.bootstrapSession();
    await flushMicrotasks();

    const nextScope: ShellUrlState = {
      ...REFERENCE_SHELL_STATE,
      cluster: "north",
      unit: "DELHI",
    };
    const reconcile = runtime.reconcile(nextScope);

    second.resolve(
      new Response(
        JSON.stringify(
          createSummaryResponse({
            scope: {
              orgId: SHELL_AUTHORITY.group.id,
              clusterId: "north",
              unitId: "DELHI",
            },
            metrics: createSummaryResponse({
              scope: {
                orgId: SHELL_AUTHORITY.group.id,
                clusterId: "north",
                unitId: "DELHI",
              },
            }).metrics.map((metric) => ({
              ...metric,
              scope: { level: "unit", scopeId: "DELHI" as const },
              value: metric.metricId === "U2" ? 303 : metric.value,
            })),
          }),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await reconcile;

    first.resolve(
      new Response(JSON.stringify(createSummaryResponse()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await bootstrap;
    await Promise.resolve();

    const html = renderApp(runtime, nextScope);
    expect(calls.some((call) => call.url.includes("HITECH"))).toBe(true);
    expect(calls.some((call) => call.url.includes("DELHI"))).toBe(true);
    expect(runtime.getSnapshot().summary.status).toBe("success");
    expect(html).toContain("303");
    expect(html).not.toContain(">126<");
  });

  it.each([
    ["403 forbidden", 403, "forbidden", "You do not have access to this unit."],
    [
      "422 mapping unavailable",
      422,
      "mapping_unavailable",
      "Unit mapping is unavailable right now.",
    ],
    [
      "503 data unavailable",
      503,
      "data_unavailable",
      "Summary data is unavailable right now.",
    ],
  ] as const)(
    "renders a safe summary state for %s responses and clears prior metrics",
    async (_, status, expectedCode, expectedMessage) => {
      const rawErrorBody =
        "MRN-778899 patient John Doe admission blocked due to payer";
      const { fetchMock } = createQueuedFetch([
        () => createResponse({ principal: createPrincipal() }, 200),
        () => createResponse(createSummaryResponse(), 200),
        () => createResponse({ error: rawErrorBody }, status),
      ]);
      const runtime = createAppRuntime({
        authority: SHELL_AUTHORITY,
        fetch: fetchMock,
      });

      runtime.reconcile(REFERENCE_SHELL_STATE);
      await runtime.bootstrapSession();
      expect(renderApp(runtime)).toContain("14.5");

      await runtime.reconcile({
        ...REFERENCE_SHELL_STATE,
        to: "2026-08-28",
      });

      const html = renderApp(runtime);
      expect(runtime.getSnapshot().summary).toMatchObject({
        status: "error",
        code: expectedCode,
      });
      expect(html).toContain("Summary unavailable");
      expect(html).toContain(expectedMessage);
      expect(html).not.toContain("14.5");
      expect(html).not.toContain("Admission Volume");
      expect(html).not.toContain(rawErrorBody);
    },
  );
});
