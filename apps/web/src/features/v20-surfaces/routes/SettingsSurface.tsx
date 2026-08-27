import { useEffect, useState, type ReactNode } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import {
  INSIGHT_DIAGNOSTIC_FIELDS,
  STATUS_BAND_FIELDS,
  createInitialSettingsDraft,
  getGovernedDraftScopeKey,
  sanitizeDraftNumber,
} from "../governed-draft-state.js";
import { SectionTitle, SurfaceNotice, TableShell } from "../primitives.js";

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

export function SettingsSurface({ state }: { state: ShellUrlState }) {
  const [draft, setDraft] = useState(createInitialSettingsDraft);
  const draftScopeKey = getGovernedDraftScopeKey(state);

  useEffect(() => {
    setDraft(createInitialSettingsDraft());
  }, [draftScopeKey]);

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <SurfaceNotice title="Draft only">
        Governed persistence unavailable.
        <br />
        Access, thresholds, owners, and exception drafts reset on scope change,
        route change, sign-out, or remount.
        <br />
        Governed settings and access-management writes are pending.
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
