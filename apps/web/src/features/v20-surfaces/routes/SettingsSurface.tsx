import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  GovernedScope,
  ServiceWindowAuditEntry,
  PetCapabilityAuditEntry,
  ServiceWindowValue,
} from "@aster/contracts";
import {
  readServiceWindow,
  readServiceWindowHistory,
  writeServiceWindow,
} from "../service-window.js";
import {
  readPetCapability,
  readPetCapabilityHistory,
  writePetCapability,
} from "../pet-capability.js";
import type { PetCapabilityValue, OppServiceListValue } from "@aster/contracts";
import { readOppServiceList } from "../opp-service-list.js";
import type { ShellUrlState } from "../../../shell/types.js";
import {
  INSIGHT_DIAGNOSTIC_FIELDS,
  STATUS_BAND_FIELDS,
  createInitialSettingsDraft,
  sanitizeDraftNumber,
} from "../governed-draft-state.js";
import { SectionTitle, SurfaceNotice, TableShell } from "../primitives.js";

export function settingsScopeKey(scope: GovernedScope): string {
  return JSON.stringify([scope.orgId, scope.clusterId, scope.unitId]);
}

function SettingsTable({
  caption,
  children,
}: {
  caption: string;
  children: ReactNode;
}) {
  return (
    <div className="tbl-wrap surface-table-wrap">
      <table className="surface-table">
        <caption className="surface-table__caption">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

function PetCapabilityEditor({
  scope,
  onSessionExpired,
  onPetCapabilitySaved,
}: {
  scope: GovernedScope;
  onSessionExpired?: () => void;
  onPetCapabilitySaved?: () => void;
}) {
  const [approved, setApproved] = useState<PetCapabilityValue | null>(null);
  const [draft, setDraft] = useState<"" | "enabled" | "disabled">("");
  const [status, setStatus] = useState<
    | "loading"
    | "ready"
    | "saving"
    | "conflict"
    | "unavailable"
    | "forbidden"
    | "unauthenticated"
    | "rate_limited"
  >("loading");
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const saveAbort = useRef<AbortController | null>(null);
  const onExpired = useRef(onSessionExpired);
  onExpired.current = onSessionExpired;

  useEffect(() => {
    const controller = new AbortController();
    setApproved(null);
    setDraft("");
    setMessage(null);
    setStatus("loading");
    void readPetCapability(scope, globalThis.fetch, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "ok") {
          setApproved(result.value);
          setDraft(
            result.value.source === "configured"
              ? result.value.enabled
                ? "enabled"
                : "disabled"
              : "",
          );
          setStatus("ready");
        } else {
          setStatus(result.status);
          if (result.status === "unauthenticated") onExpired.current?.();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unavailable");
      });
    return () => {
      controller.abort();
      saveAbort.current?.abort();
    };
  }, [scope.orgId, scope.clusterId, scope.unitId, revision]);

  async function save() {
    if (
      status !== "ready" ||
      !approved ||
      !draft ||
      (approved.source === "configured" &&
        approved.enabled === (draft === "enabled"))
    )
      return;
    const enabled = draft === "enabled";
    const controller = new AbortController();
    saveAbort.current = controller;
    setStatus("saving");
    setMessage(null);
    try {
      const result = await writePetCapability(
        scope,
        enabled,
        approved.version,
        globalThis.fetch,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (result.status === "ok") {
        setApproved(result.value);
        setDraft(
          result.value.source === "configured" && result.value.enabled
            ? "enabled"
            : "disabled",
        );
        setStatus("ready");
        setMessage(
          "PET approval saved. Viewer controls refresh from the authorized capability read; PET metrics also require available source data.",
        );
        setHistoryRevision((value) => value + 1);
        onPetCapabilitySaved?.();
      } else {
        setApproved(null);
        setDraft("");
        setStatus(result.status);
        if (result.status === "unauthenticated") onExpired.current?.();
        setMessage(
          result.status === "conflict"
            ? "Version conflict. Reload the PET setting before retrying."
            : result.status === "unauthenticated"
              ? "Session expired. Sign in again."
              : "Save not confirmed. Reload before retrying.",
        );
      }
    } catch {
      if (!controller.signal.aborted) {
        setApproved(null);
        setDraft("");
        setStatus("unavailable");
        setMessage("Save not confirmed. Reload before retrying.");
      }
    } finally {
      if (saveAbort.current === controller) saveAbort.current = null;
    }
  }

  return (
    <section aria-label="PET capability">
      <SectionTitle
        title="PET capability"
        note="Per-unit governed approval. Viewer PET controls follow authorized exact-unit reads; missing or unavailable reads keep them hidden."
      />
      <form
        className="surface-action-row"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label htmlFor="pet-setting">PET setting</label>
        <select
          id="pet-setting"
          name="pet-setting"
          disabled={status !== "ready"}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value as typeof draft);
            setMessage(null);
          }}
        >
          <option value="">Choose a value</option>
          <option value="enabled">Enabled</option>
          <option value="disabled">Disabled</option>
        </select>
        <button
          type="submit"
          disabled={
            status !== "ready" ||
            !approved ||
            !draft ||
            (approved.source === "configured" &&
              approved.enabled === (draft === "enabled"))
          }
        >
          Approve &amp; save PET
        </button>
        <button
          type="button"
          disabled={status === "loading" || status === "saving"}
          onClick={() => setRevision((value) => value + 1)}
        >
          Reload PET
        </button>
        {status === "ready" && approved && (
          <span className="filterbar-note">
            {approved.source === "unset" ? (
              "Not approved for this unit."
            ) : (
              <>
                Approved version {approved.version} by{" "}
                {approved.approvedByUserId} ·{" "}
                {approved.enabled ? "Enabled" : "Disabled"} ·{" "}
                <time dateTime={approved.approvedAt}>
                  {new Date(approved.approvedAt).toLocaleString()}
                </time>
              </>
            )}
          </span>
        )}
        <span role="status">
          {message ??
            (status === "loading"
              ? "Loading PET approval"
              : status === "saving"
                ? "Saving PET approval"
                : status === "ready"
                  ? "PET setting loaded; changes require approval."
                  : status === "unauthenticated"
                    ? "Session expired. Sign in again."
                    : status === "forbidden"
                      ? "Not authorized for this unit."
                      : "PET setting unavailable. No approved value shown. Reload before retrying.")}
        </span>
      </form>
      <PetCapabilityHistory
        scope={scope}
        refresh={historyRevision}
        onSessionExpired={onSessionExpired}
      />
    </section>
  );
}

function PetCapabilityHistory({
  scope,
  refresh,
  onSessionExpired,
}: {
  scope: GovernedScope;
  refresh: number;
  onSessionExpired?: () => void;
}) {
  const [entries, setEntries] = useState<PetCapabilityAuditEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [status, setStatus] = useState<
    "loading" | "ready" | "unavailable" | "forbidden" | "unauthenticated"
  >("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const onExpired = useRef(onSessionExpired);
  onExpired.current = onSessionExpired;

  useEffect(() => {
    pending.current?.abort();
    pending.current = null;
    const controller = new AbortController();
    setEntries([]);
    setNext(null);
    setLoadingMore(false);
    setStatus("loading");
    void readPetCapabilityHistory(
      scope,
      globalThis.fetch,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "ok") {
          setEntries(result.page.entries);
          setNext(result.page.nextBeforeVersion);
          setStatus("ready");
        } else {
          setStatus(result.status);
          if (result.status === "unauthenticated") onExpired.current?.();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unavailable");
      });
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [scope.orgId, scope.clusterId, scope.unitId, refresh, revision]);

  async function loadMore() {
    if (status !== "ready" || next === null || loadingMore) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoadingMore(true);
    try {
      const result = await readPetCapabilityHistory(
        scope,
        globalThis.fetch,
        next,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (result.status === "ok") {
        setEntries((current) => [...current, ...result.page.entries]);
        setNext(result.page.nextBeforeVersion);
      } else {
        setEntries([]);
        setNext(null);
        setStatus(result.status);
        if (result.status === "unauthenticated") onExpired.current?.();
      }
    } catch {
      if (!controller.signal.aborted) {
        setEntries([]);
        setNext(null);
        setStatus("unavailable");
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return (
    <section aria-label="PET change log">
      <h3>Change log</h3>
      <button
        type="button"
        disabled={status === "loading" || loadingMore}
        onClick={() => setRevision((value) => value + 1)}
      >
        Refresh PET change log
      </button>
      {status === "ready" && entries.length > 0 && (
        <ol>
          {entries.map((entry) => (
            <li key={entry.version}>
              <strong>
                Version {entry.version} ·{" "}
                {entry.enabled ? "Enabled" : "Disabled"}
              </strong>{" "}
              · Approved by {entry.approvedByUserId} ·{" "}
              <time dateTime={entry.approvedAt}>
                {new Date(entry.approvedAt).toLocaleString()}
              </time>
            </li>
          ))}
        </ol>
      )}
      <p role="status">
        {status === "loading"
          ? "Loading PET change log"
          : status === "ready"
            ? entries.length === 0
              ? "No approved PET changes for this unit."
              : "Showing approved PET changes for this unit."
            : status === "unauthenticated"
              ? "Session expired. Sign in again."
              : status === "forbidden"
                ? "PET change log not authorized for this unit."
                : "PET change log unavailable. No history shown."}
      </p>
      {status === "ready" && next !== null && (
        <button
          type="button"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? "Loading more" : "Load more"}
        </button>
      )}
    </section>
  );
}

function OppServiceListStatus({
  scope,
  onSessionExpired,
}: {
  scope: GovernedScope;
  onSessionExpired?: () => void;
}) {
  const [approved, setApproved] = useState<OppServiceListValue | null>(null);
  const [status, setStatus] = useState<
    "loading" | "ready" | "unavailable" | "forbidden" | "unauthenticated"
  >("loading");
  const [revision, setRevision] = useState(0);
  const onExpired = useRef(onSessionExpired);
  onExpired.current = onSessionExpired;

  useEffect(() => {
    const controller = new AbortController();
    setApproved(null);
    setStatus("loading");
    void readOppServiceList(scope, globalThis.fetch, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "ok") {
          setApproved(result.value);
          setStatus("ready");
        } else {
          setStatus(result.status);
          if (result.status === "unauthenticated") onExpired.current?.();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unavailable");
      });
    return () => controller.abort();
  }, [scope.orgId, scope.clusterId, scope.unitId, revision]);

  return (
    <section aria-label="OPP service list">
      <SectionTitle
        title="OPP service list"
        note="Exact-unit Admin approval status only. Source-ID mapping still needs verification; conversion metrics are not connected."
      />
      <button
        type="button"
        disabled={status === "loading"}
        onClick={() => setRevision((value) => value + 1)}
      >
        Refresh OPP service list
      </button>
      {status === "ready" && approved?.source === "configured" && (
        <>
          <p>
            Approved version {approved.version} by {approved.approvedByUserId} ·{" "}
            <time dateTime={approved.approvedAt}>
              {new Date(approved.approvedAt).toLocaleString()}
            </time>
          </p>
          {approved.serviceIds.length > 0 && (
            <ul>
              {approved.serviceIds.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <p role="status">
        {status === "loading"
          ? "Loading OPP service list"
          : status === "ready"
            ? approved?.source === "unset"
              ? "Not approved for this unit."
              : approved?.source === "configured" &&
                  approved.serviceIds.length === 0
                ? "Approved empty list for this unit."
                : "Showing approved service IDs for this unit."
            : status === "unauthenticated"
              ? "Session expired. Sign in again."
              : status === "forbidden"
                ? "Not authorized for this unit."
                : "OPP service list unavailable. No approved value shown."}
      </p>
    </section>
  );
}

function ServiceWindowEditor({
  scope,
  onSessionExpired,
  onRefreshHistory,
  restoreSelection,
  onSavingChange,
}: {
  scope: GovernedScope;
  onSessionExpired?: () => void;
  onRefreshHistory: () => void;
  onSavingChange: (saving: boolean) => void;
  restoreSelection?: {
    scope: GovernedScope;
    entry: ServiceWindowAuditEntry;
    nonce: number;
  } | null;
}) {
  const [approved, setApproved] = useState<ServiceWindowValue | null>(null);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<
    | "loading"
    | "ready"
    | "saving"
    | "conflict"
    | "rate_limited"
    | "unavailable"
    | "forbidden"
    | "unauthenticated"
  >("loading");
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [restoreFromVersion, setRestoreFromVersion] = useState<number | null>(
    null,
  );
  const saveAbort = useRef<AbortController | null>(null);
  const appliedRestore = useRef<number | null>(null);
  const onExpired = useRef(onSessionExpired);
  onExpired.current = onSessionExpired;

  useEffect(() => {
    const controller = new AbortController();
    setApproved(null);
    setDraft("");
    setRestoreFromVersion(null);
    setStatus("loading");
    setMessage(null);
    void readServiceWindow(scope, globalThis.fetch, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "ok") {
          setApproved(result.value);
          setDraft(String(result.value.days));
          setStatus("ready");
        } else {
          setStatus(result.status);
          if (result.status === "unauthenticated") onExpired.current?.();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unavailable");
      });
    return () => {
      controller.abort();
      saveAbort.current?.abort();
    };
  }, [scope.orgId, scope.clusterId, scope.unitId, revision]);

  useEffect(() => {
    if (
      status !== "ready" ||
      !approved ||
      !restoreSelection ||
      appliedRestore.current === restoreSelection.nonce ||
      restoreSelection.scope.orgId !== scope.orgId ||
      restoreSelection.scope.clusterId !== scope.clusterId ||
      restoreSelection.scope.unitId !== scope.unitId
    )
      return;
    appliedRestore.current = restoreSelection.nonce;
    const { entry } = restoreSelection;
    if (entry.version >= approved.version) {
      setDraft(String(approved.days));
      setRestoreFromVersion(null);
      setMessage(
        "That version is current or newer. Choose an earlier version.",
      );
    } else {
      setDraft(String(entry.days));
      setRestoreFromVersion(entry.version);
      setMessage(
        `Prepared ${entry.days} days from version ${entry.version}. Approve & save to create a new version.`,
      );
    }
  }, [
    approved,
    status,
    restoreSelection,
    scope.orgId,
    scope.clusterId,
    scope.unitId,
  ]);

  async function handleSave() {
    if (status !== "ready" || !approved) return;
    const input = draft.trim();
    const days = Number(input);
    if (!/^[1-9]\d*$/.test(input) || !Number.isSafeInteger(days)) {
      setMessage("Enter a positive whole number of days.");
      return;
    }
    if (days === approved.days && restoreFromVersion === null) return;
    const controller = new AbortController();
    saveAbort.current = controller;
    setStatus("saving");
    onSavingChange(true);
    setMessage(null);
    try {
      const result = await writeServiceWindow(
        scope,
        days,
        approved.version,
        globalThis.fetch,
        controller.signal,
        restoreFromVersion ?? undefined,
      );
      if (controller.signal.aborted) return;
      if (result.status === "ok") {
        setApproved(result.value);
        setDraft(String(result.value.days));
        setRestoreFromVersion(null);
        setStatus("ready");
        setMessage(
          "Approved setting saved. Conversion metrics are not yet connected.",
        );
        onRefreshHistory();
      } else {
        setStatus(result.status);
        if (result.status === "unauthenticated") onExpired.current?.();
        setMessage(
          result.status === "conflict"
            ? "Version conflict. Reload the current setting before retrying."
            : result.status === "unauthenticated"
              ? "Session expired. Sign in again."
              : "Save not confirmed. Reload before retrying.",
        );
      }
    } catch {
      if (!controller.signal.aborted) {
        setStatus("unavailable");
        setMessage("Save not confirmed. Reload before retrying.");
      }
    } finally {
      if (saveAbort.current === controller) {
        saveAbort.current = null;
        if (!controller.signal.aborted) onSavingChange(false);
      }
    }
  }

  return (
    <form
      className="surface-action-row"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
    >
      <label htmlFor="service-window-days">Window (days)</label>
      <input
        disabled={status !== "ready"}
        id="service-window-days"
        min="1"
        onChange={(event) => {
          setDraft(event.target.value);
          setRestoreFromVersion(null);
          setMessage(null);
        }}
        step="1"
        type="number"
        value={draft}
      />
      <button
        disabled={
          status !== "ready" ||
          !approved ||
          (draft.trim() === String(approved.days) &&
            restoreFromVersion === null)
        }
        type="submit"
      >
        Approve &amp; save
      </button>
      {status === "ready" &&
        approved?.source === "configured" &&
        approved.days !== 7 && (
          <button
            type="button"
            onClick={() => {
              setDraft("7");
              setRestoreFromVersion(null);
              setMessage(
                "Prepared 7 days as a new approved unit override. Approve & save to create a new version.",
              );
            }}
          >
            Prepare 7-day group value
          </button>
        )}
      <button
        disabled={status === "loading" || status === "saving"}
        onClick={() => {
          setRevision((value) => value + 1);
          onRefreshHistory();
        }}
        type="button"
      >
        Reload
      </button>
      {approved && status === "ready" && (
        <span className="filterbar-note">
          {approved.source === "default" ? (
            `Group default · ${approved.days} days · not overridden`
          ) : (
            <>
              Approved version {approved.version} by {approved.approvedByUserId}{" "}
              · {approved.days} days ·{" "}
              <time dateTime={approved.approvedAt}>
                {new Date(approved.approvedAt).toLocaleString()}
              </time>
            </>
          )}
        </span>
      )}
      <span role="status">
        {message ??
          (status === "loading"
            ? "Loading approved window"
            : status === "saving"
              ? "Saving approved window"
              : status === "ready" && approved
                ? `${approved.source === "default" ? "Group default" : `Approved version ${approved.version}`} · ${approved.days} days`
                : status === "unauthenticated"
                  ? "Session expired. Sign in again."
                  : status === "forbidden"
                    ? "Not authorized for this unit."
                    : "Service unavailable. No approved value shown.")}
      </span>
    </form>
  );
}

function ServiceWindowHistory({
  scope,
  refresh,
  onSessionExpired,
  onSelectHistory,
  selectionDisabled,
}: {
  scope: GovernedScope;
  refresh: number;
  onSessionExpired?: () => void;
  onSelectHistory: (entry: ServiceWindowAuditEntry) => void;
  selectionDisabled: boolean;
}) {
  const [entries, setEntries] = useState<ServiceWindowAuditEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [status, setStatus] = useState<
    "loading" | "ready" | "unavailable" | "forbidden" | "unauthenticated"
  >("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const onExpired = useRef(onSessionExpired);
  onExpired.current = onSessionExpired;

  useEffect(() => {
    const controller = new AbortController();
    setEntries([]);
    setNext(null);
    setLoadingMore(false);
    setStatus("loading");
    void readServiceWindowHistory(
      scope,
      globalThis.fetch,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "ok") {
          setEntries(result.page.entries);
          setNext(result.page.nextBeforeVersion);
          setStatus("ready");
        } else {
          setStatus(result.status);
          if (result.status === "unauthenticated") onExpired.current?.();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unavailable");
      });
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [scope.orgId, scope.clusterId, scope.unitId, refresh, revision]);

  async function loadMore() {
    if (status !== "ready" || next === null || loadingMore) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoadingMore(true);
    try {
      const result = await readServiceWindowHistory(
        scope,
        globalThis.fetch,
        next,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (result.status === "ok") {
        setEntries((current) => [...current, ...result.page.entries]);
        setNext(result.page.nextBeforeVersion);
      } else {
        setEntries([]);
        setNext(null);
        setStatus(result.status);
        if (result.status === "unauthenticated") onExpired.current?.();
      }
    } catch {
      if (!controller.signal.aborted) {
        setEntries([]);
        setNext(null);
        setStatus("unavailable");
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return (
    <section aria-labelledby="service-window-history-title">
      <h2 id="service-window-history-title">Change log</h2>
      <button
        disabled={status === "loading" || loadingMore}
        onClick={() => setRevision((value) => value + 1)}
        type="button"
      >
        Refresh change log
      </button>
      {status === "ready" && entries.length > 0 && (
        <ol>
          {entries.map((entry) => (
            <li key={entry.version}>
              <strong>
                Version {entry.version} · {entry.days} days
              </strong>{" "}
              · Approved by {entry.approvedByUserId} ·{" "}
              <time dateTime={entry.approvedAt}>
                {new Date(entry.approvedAt).toLocaleString()}
              </time>{" "}
              {entry.restoredFromVersion !== undefined && (
                <span>
                  · Restored from version {entry.restoredFromVersion}{" "}
                </span>
              )}
              <button
                type="button"
                disabled={selectionDisabled}
                onClick={() => onSelectHistory(entry)}
              >
                {`Use version ${entry.version}'s days`}
              </button>
            </li>
          ))}
        </ol>
      )}
      <p role="status">
        {status === "loading"
          ? "Loading change log"
          : status === "ready"
            ? entries.length === 0
              ? "No approved changes for this unit."
              : "Showing approved changes for this unit."
            : status === "unauthenticated"
              ? "Session expired. Sign in again."
              : status === "forbidden"
                ? "Change log not authorized for this unit."
                : "Change log unavailable. No history shown."}
      </p>
      {status === "ready" && next !== null && (
        <button
          disabled={loadingMore}
          onClick={() => void loadMore()}
          type="button"
        >
          {loadingMore ? "Loading more" : "Load more"}
        </button>
      )}
    </section>
  );
}

type SettingsSurfaceProps = {
  state: ShellUrlState;
  nonclinical?: boolean;
  serviceWindowScope?: GovernedScope | null;
  onSessionExpired?: () => void;
  onPetCapabilitySaved?: () => void;
};

function ScopedSettingsSurface({
  serviceWindowScope,
  nonclinical,
  onSessionExpired,
  onPetCapabilitySaved,
}: SettingsSurfaceProps) {
  const [draft, setDraft] = useState(createInitialSettingsDraft);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [serviceWindowSaving, setServiceWindowSaving] = useState(false);
  const [restoreSelection, setRestoreSelection] = useState<{
    scope: GovernedScope;
    entry: ServiceWindowAuditEntry;
    nonce: number;
  } | null>(null);
  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="page-title"
    >
      <SectionTitle
        title="Service time window"
        note="Per-unit approved setting. Conversion metrics are not yet connected to this configuration."
      />
      {serviceWindowScope ? (
        <ServiceWindowEditor
          key={settingsScopeKey(serviceWindowScope)}
          scope={serviceWindowScope}
          onSessionExpired={onSessionExpired}
          onRefreshHistory={() => setHistoryRevision((value) => value + 1)}
          restoreSelection={restoreSelection}
          onSavingChange={setServiceWindowSaving}
        />
      ) : (
        <p className="filterbar-note">
          Select an authorized unit to load its service window.
        </p>
      )}
      {serviceWindowScope && (
        <ServiceWindowHistory
          key={settingsScopeKey(serviceWindowScope)}
          scope={serviceWindowScope}
          refresh={historyRevision}
          onSessionExpired={onSessionExpired}
          selectionDisabled={serviceWindowSaving}
          onSelectHistory={(entry) =>
            setRestoreSelection((current) => ({
              scope: serviceWindowScope,
              entry,
              nonce: (current?.nonce ?? 0) + 1,
            }))
          }
        />
      )}
      {serviceWindowScope && !nonclinical && (
        <PetCapabilityEditor
          key={settingsScopeKey(serviceWindowScope)}
          scope={serviceWindowScope}
          onSessionExpired={onSessionExpired}
          onPetCapabilitySaved={onPetCapabilitySaved}
        />
      )}
      {serviceWindowScope && !nonclinical && (
        <OppServiceListStatus
          key={settingsScopeKey(serviceWindowScope)}
          scope={serviceWindowScope}
          onSessionExpired={onSessionExpired}
        />
      )}
      <SurfaceNotice title="Draft only">
        Governed persistence unavailable for the other settings sections.
        <br />
        Access, thresholds, owners, and exception drafts reset on scope change,
        route change, sign-out, or remount.
        <br />
        Other governed settings and access-management writes are pending.
      </SurfaceNotice>

      <SectionTitle title="Access control" />
      <TableShell
        columns={["User", "Role", "Units", "Pages", "Status"]}
        emptyMessage="Governed user, role, and page authority data are not configured in this worktree."
      />
      <div className="surface-action-row">
        <button disabled type="button">
          + Add user unavailable
        </button>
        <span className="filterbar-note">
          Admin changes are governed and cannot be applied from this local
          draft.
        </span>
      </div>

      <SectionTitle
        note="Configuration ledger missing or partial. Rule rows stay empty until governed authority is connected."
        title="Rule Engine"
      />
      <TableShell
        columns={["Config key", "Description", "Unit", "Value", "Status"]}
        emptyMessage="Governed rule-engine configuration rows are unavailable."
      />

      <SectionTitle
        note="Not configured. These inputs update local draft display only."
        title="KPI status bands"
      />
      <SettingsTable caption="KPI status bands draft">
        <thead>
          <tr>
            <th style={{ width: "46%" }}>Rule</th>
            <th>Threshold</th>
            <th>Applies to</th>
          </tr>
        </thead>
        <tbody>
          {STATUS_BAND_FIELDS.map((field) => (
            <tr key={field.id}>
              <td>
                <b>{field.label}</b> {field.description}
              </td>
              <td className="surface-table__cell--control">
                <label className="surface-inline-field" htmlFor={field.id}>
                  <span className="surface-sr-only">
                    {field.label} threshold
                  </span>
                  <input
                    id={field.id}
                    inputMode="decimal"
                    maxLength={6}
                    placeholder="Not configured"
                    type="text"
                    value={draft.statusBands[field.id]}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        statusBands: {
                          ...current.statusBands,
                          [field.id]: sanitizeDraftNumber(
                            event.target.value,
                            6,
                          ),
                        },
                      }))
                    }
                  />
                </label>
                <span className="surface-inline-field__suffix">
                  {field.hint}
                </span>
              </td>
              <td>{field.appliesTo}</td>
            </tr>
          ))}
        </tbody>
      </SettingsTable>

      <SectionTitle
        note="Not configured. These inputs update local draft display only."
        title="Insight diagnostics"
      />
      <SettingsTable caption="Insight diagnostics draft">
        <thead>
          <tr>
            <th style={{ width: "46%" }}>Logic</th>
            <th>Threshold</th>
            <th>Fires when</th>
          </tr>
        </thead>
        <tbody>
          {INSIGHT_DIAGNOSTIC_FIELDS.map((field) => (
            <tr key={field.id}>
              <td>
                <b>{field.label}</b> {field.description}
              </td>
              <td className="surface-table__cell--control">
                <label className="surface-inline-field" htmlFor={field.id}>
                  <span className="surface-sr-only">
                    {field.label} threshold
                  </span>
                  <input
                    id={field.id}
                    inputMode="decimal"
                    maxLength={6}
                    placeholder="Not configured"
                    type="text"
                    value={draft.diagnostics[field.id]}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        diagnostics: {
                          ...current.diagnostics,
                          [field.id]: sanitizeDraftNumber(
                            event.target.value,
                            6,
                          ),
                        },
                      }))
                    }
                  />
                </label>
                <span className="surface-inline-field__suffix">
                  {field.hint}
                </span>
              </td>
              <td>{field.firesWhen}</td>
            </tr>
          ))}
        </tbody>
      </SettingsTable>

      <SectionTitle
        note="Governed recipients and KPI rows are not configured, so these controls remain unavailable."
        title="Exception Management"
      />
      <TableShell
        columns={[
          "KPI",
          "Trigger when",
          "Threshold",
          "Notify user",
          "Alert",
          "Status",
        ]}
        emptyMessage="Governed KPI assignments, recipient options, and alert routing are unavailable."
      />

      <SectionTitle
        note="Free-text owner details are withheld until governed authority is connected."
        title="Metric Owners"
      />
      <TableShell
        columns={["KPI", "Owner name", "Role / title", "Email"]}
        emptyMessage="Governed metric owner records are unavailable."
      />
    </section>
  );
}

export function SettingsSurface(props: SettingsSurfaceProps) {
  const key = JSON.stringify([
    props.state.scopeLevel,
    props.state.cluster,
    props.state.unit,
    props.state.doctor,
    props.serviceWindowScope?.orgId,
    props.serviceWindowScope?.clusterId,
    props.serviceWindowScope?.unitId,
  ]);
  return <ScopedSettingsSurface key={key} {...props} />;
}
