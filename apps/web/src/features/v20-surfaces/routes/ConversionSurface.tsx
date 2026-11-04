import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ConversionSavedViewShareUpdateSchema } from "@aster/contracts";
import type {
  ConversionSavedView,
  ConversionSavedViewShareState,
  GovernedScope,
} from "@aster/contracts";
import {
  listConversionSavedViews,
  listConversionSharedViews,
  readConversionSharedView,
  readConversionSavedViewShares,
  writeConversionSavedViewShares,
  writeConversionSavedView,
} from "../conversion-saved-view.js";
import type { ShellUrlState } from "../../../shell/types.js";
import {
  CONVERSION_TEMPLATE_PLACEHOLDER,
  OPP_FULFILMENT_OPTIONS,
  createInitialReportsDraft,
  getGovernedDraftScopeKey,
  sanitizeDraftText,
} from "../governed-draft-state.js";
import type {
  ConversionColumnKey,
  ConversionTabKey,
  FeatureModalDefinition,
  FeatureViewMode,
} from "../feature-state.js";
import {
  CONVERSION_COLUMNS,
  CONVERSION_TABS,
  createInitialConversionColumnsState,
  createInitialConversionSortState,
  toggleConversionColumn,
  toggleSortDirection,
} from "../feature-state.js";
// ponytail: synthetic sandbox data until real governed sources are wired.
import {
  buildConversionDemo,
  buildTrendSeries,
  formatCount,
  formatPct,
} from "../demo-data.js";
import type { ConversionDemo } from "../demo-data.js";
import {
  DemoTrendList,
  EmptyState,
  MetricCardButton,
  ReadOnlyMetricCard,
  SectionTitle,
  SurfaceFieldset,
  SurfaceInputField,
  SurfaceNotice,
  SurfaceSelectField,
  SurfaceDialog,
  SurfaceModeToggle,
  SurfacePanel,
} from "../primitives.js";

const CONVERSION_MODAL_REGISTRY: Record<string, FeatureModalDefinition> = {
  reconcile: {
    key: "reconcile",
    title: "Reconcile — admitted without advice",
    subtitle: "HIS admissions not present in the advised conversion slice.",
    bodyTitle: "Governed reconciliation rows unavailable",
    description:
      "The v20 reconciliation shell is preserved, but admitted-without-advice rows are not connected in this worktree.",
  },
  leadlost: {
    key: "leadlost",
    title: "Lost leads — UHID detail",
    subtitle:
      "Lead-lost detail requires governed rows and approved loss reasons.",
    bodyTitle: "Governed loss detail unavailable",
    description:
      "The modal interaction is preserved, but the route cannot render safe lost-lead detail without approved governed records.",
  },
  leadsource: {
    key: "leadsource",
    title: "Lead Source — UHID detail",
    subtitle: "Source field detail requires governed CRM rows.",
    bodyTitle: "Governed source detail unavailable",
    description:
      "The source modal entry point is preserved, but service-line and UHID detail is not connected here.",
  },
  oppleak: {
    key: "oppleak",
    title: "Why prescriptions are filled outside",
    subtitle: "Recoverable pharmacy leakage reasons require governed records.",
    bodyTitle: "Governed fulfilment detail unavailable",
    description:
      "The OPP leakage explanation surface is preserved, but route-level reason rows and affected records are not connected.",
  },
};

function ConversionReportTable({
  isChooserOpen,
  hiddenColumns,
  sortKey,
  sortDirection,
  onToggleColumn,
  onSort,
  rows,
}: {
  isChooserOpen: boolean;
  hiddenColumns: ReadonlySet<ConversionColumnKey>;
  sortKey: ConversionColumnKey;
  sortDirection: "asc" | "desc";
  onToggleColumn: (column: ConversionColumnKey) => void;
  onSort: (column: ConversionColumnKey) => void;
  rows: ConversionDemo["reportRows"];
}) {
  const visibleColumns = useMemo(
    () => CONVERSION_COLUMNS.filter((column) => !hiddenColumns.has(column.key)),
    [hiddenColumns],
  );
  // ponytail: synthetic sandbox rows until governed conversion detail is wired.
  const cellsFor = (
    row: ConversionDemo["reportRows"][number],
  ): Record<ConversionColumnKey, string> => ({
    department: row.department,
    "opd-billed": formatCount(row.billed),
    "admitted-his": formatCount(row.admittedHis),
    "op-to-ip-conv": formatPct(
      row.billed > 0 ? (row.admittedFromAdvised / row.billed) * 100 : 0,
    ),
    "revenue-lacs": row.revenueLacs.toFixed(1),
    "opd-captured": formatCount(row.captured),
    compliance: formatPct(
      row.billed > 0 ? (row.captured / row.billed) * 100 : 0,
    ),
    "advised-from-captured": formatCount(row.advised),
    "advised-pct": formatPct(
      row.captured > 0 ? (row.advised / row.captured) * 100 : 0,
    ),
    "admitted-from-advised": formatCount(row.admittedFromAdvised),
    converted: formatPct(
      row.advised > 0 ? (row.admittedFromAdvised / row.advised) * 100 : 0,
    ),
    "lost-leads": formatCount(row.lost),
    "lost-pct": formatPct(row.advised > 0 ? (row.lost / row.advised) * 100 : 0),
    pipeline: formatCount(row.pipeline),
    "pipeline-pct": formatPct(
      row.advised > 0 ? (row.pipeline / row.advised) * 100 : 0,
    ),
    "pipeline-value-lacs": row.pipelineValueLacs.toFixed(1),
    "spillover-adm": formatCount(row.spillover),
  });

  return (
    <>
      {isChooserOpen ? (
        <div
          aria-label="Choose columns to display"
          className="surface-column-panel"
          role="group"
        >
          {CONVERSION_COLUMNS.map((column) => (
            <label
              key={column.key}
              className={`surface-column-panel__item ${column.key === "department" ? "is-locked" : ""}`}
            >
              <input
                aria-label={column.label}
                checked={!hiddenColumns.has(column.key)}
                disabled={column.key === "department"}
                type="checkbox"
                onChange={() => onToggleColumn(column.key)}
              />
              <span>{column.label}</span>
            </label>
          ))}
        </div>
      ) : null}

      <div className="tbl-wrap surface-table-wrap">
        <table className="surface-table">
          <thead>
            <tr>
              {visibleColumns.map((column) => (
                <th
                  key={column.key}
                  aria-sort={
                    sortKey === column.key
                      ? sortDirection === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    className="surface-sort-header"
                    type="button"
                    onClick={() => onSort(column.key)}
                  >
                    <span>{column.label}</span>
                    <span aria-hidden="true">
                      {sortKey === column.key
                        ? sortDirection === "asc"
                          ? "^"
                          : "v"
                        : "<>"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...rows]
              .map(cellsFor)
              .sort((a, b) => {
                const left = a[sortKey];
                const right = b[sortKey];
                const leftNum = Number.parseFloat(left.replace(/[^\d.-]/g, ""));
                const rightNum = Number.parseFloat(
                  right.replace(/[^\d.-]/g, ""),
                );
                const cmp =
                  Number.isNaN(leftNum) || Number.isNaN(rightNum)
                    ? left.localeCompare(right)
                    : leftNum - rightNum;
                return sortDirection === "asc" ? cmp : -cmp;
              })
              .map((cells) => (
                <tr key={cells.department}>
                  {visibleColumns.map((column) => (
                    <td key={column.key}>{cells[column.key]}</td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function AdmissionPanel({
  conversionTemplateName,
  mode,
  demo,
  shellState,
  isChooserOpen,
  hiddenColumns,
  sortKey,
  sortDirection,
  onTemplateNameChange,
  onResetColumnsDraft,
  onOpenModal,
  onToggleChooser,
  onToggleColumn,
  onSort,
  onModeChange,
  savedViews,
  selectedView,
  savedViewStatus,
  canWrite,
  onSelectView,
  onApplyView,
  onSaveView,
  onReloadViews,
  sharedViews,
  sharedSelected,
  sharedStatus,
  onSelectShared,
  onApplyShared,
  onReloadShared,
  shares,
  shareDraft,
  shareStatus,
  recipientsValid,
  removedRecipients,
  confirmRemoval,
  onOpenShares,
  onShareDraft,
  onConfirmRemoval,
  onSaveShares,
}: {
  demo: ConversionDemo;
  shellState: ShellUrlState;
  sharedViews: ConversionSavedView[];
  sharedSelected: ConversionSavedView | null;
  sharedStatus: string;
  onSelectShared: (key: string) => void;
  onApplyShared: () => void;
  onReloadShared: () => void;
  shares: ConversionSavedViewShareState | null;
  shareDraft: string;
  shareStatus: string;
  recipientsValid: boolean;
  removedRecipients: string[];
  confirmRemoval: boolean;
  onOpenShares: () => void;
  onShareDraft: (value: string) => void;
  onConfirmRemoval: (checked: boolean) => void;
  onSaveShares: () => void;
  savedViews: ConversionSavedView[];
  selectedView: ConversionSavedView | null;
  savedViewStatus: string;
  canWrite: boolean;
  onSelectView: (id: string) => void;
  onApplyView: () => void;
  onSaveView: (update: boolean) => void;
  onReloadViews: () => void;
  conversionTemplateName: string;
  mode: FeatureViewMode;
  isChooserOpen: boolean;
  hiddenColumns: ReadonlySet<ConversionColumnKey>;
  sortKey: ConversionColumnKey;
  sortDirection: "asc" | "desc";
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
  onTemplateNameChange: (value: string) => void;
  onResetColumnsDraft: () => void;
  onToggleChooser: () => void;
  onToggleColumn: (column: ConversionColumnKey) => void;
  onSort: (column: ConversionColumnKey) => void;
  onModeChange: (mode: FeatureViewMode) => void;
}) {
  return (
    <>
      <SurfaceModeToggle mode={mode} onChange={onModeChange} />
      <SurfacePanel title={mode === "pit" ? "Point in Time" : "Trendline"}>
        {mode === "pit" ? (
          <div className="surface-grid surface-grid--metrics">
            {[
              { title: "OPD Billed", value: formatCount(demo.billed) },
              { title: "Captured", value: formatCount(demo.captured) },
              { title: "Advised", value: formatCount(demo.advised) },
              { title: "Converted", value: formatCount(demo.converted) },
              { title: "Pipeline", value: formatCount(demo.pipeline) },
              { title: "Lost", value: formatCount(demo.lost) },
            ].map(({ title, value }, index) => (
              <ReadOnlyMetricCard
                key={title}
                description="Sandbox funnel metric for the selected window."
                title={title}
                value={value}
                tone={
                  index === 1 || index === 3
                    ? "teal"
                    : index === 2 || index === 4
                      ? "amber"
                      : index === 5
                        ? "red"
                        : "default"
                }
              />
            ))}
          </div>
        ) : (
          <div className="surface-grid surface-grid--trend">
            {[
              { title: "OPD Billed", base: demo.billed, pct: false },
              {
                title: "Capture %",
                base: (demo.captured / demo.billed) * 100,
                pct: true,
              },
              {
                title: "Advised %",
                base: (demo.advised / demo.captured) * 100,
                pct: true,
              },
              {
                title: "Advised to IP Conversion %",
                base: (demo.converted / demo.advised) * 100,
                pct: true,
              },
              {
                title: "OP to IP %",
                base: (demo.converted / demo.billed) * 100,
                pct: true,
              },
              {
                title: "Lost %",
                base: (demo.lost / demo.advised) * 100,
                pct: true,
              },
            ].map(({ title, base, pct }) => (
              <article key={title} className="surface-trend-card">
                <h4>{title}</h4>
                <DemoTrendList
                  points={buildTrendSeries(shellState, title, base, pct)}
                />
              </article>
            ))}
          </div>
        )}

        <div className="surface-inline-card">
          <div>
            <p className="surface-inline-card__eyebrow">Hospital Actuals</p>
            <h4>HIS</h4>
            <p>
              {`HIS admitted ${formatCount(demo.hisAdmitted)} vs ${formatCount(demo.converted)} converted in the sandbox slice.`}
            </p>
          </div>
          <button type="button" onClick={() => onOpenModal("reconcile")}>
            Reconcile admission data
          </button>
        </div>
      </SurfacePanel>

      <SectionTitle title="Conversion report" />
      <div className="surface-action-row">
        <button
          aria-expanded={isChooserOpen}
          type="button"
          onClick={onToggleChooser}
        >
          Choose columns
        </button>
        <SurfaceSelectField
          description="Owner-private configuration; selecting does not apply it."
          disabled={savedViewStatus !== "ready" || shareStatus === "saving"}
          id="conv-tpl-sel"
          label="Saved view"
          options={[
            { value: "", label: CONVERSION_TEMPLATE_PLACEHOLDER },
            ...savedViews.map((view) => ({ value: view.id, label: view.name })),
          ]}
          value={selectedView?.id ?? ""}
          onChange={onSelectView}
        />
        <button
          disabled={!selectedView || savedViewStatus !== "ready"}
          type="button"
          onClick={onApplyView}
        >
          Apply view
        </button>
        <button type="button" onClick={onReloadViews}>
          Reload views
        </button>
        <button
          disabled={
            !selectedView ||
            savedViewStatus !== "ready" ||
            shareStatus === "saving"
          }
          type="button"
          onClick={onOpenShares}
        >
          Manage sharing
        </button>
        <button disabled type="button">
          Download view (Excel) unavailable
        </button>
        <span className="filterbar-note">Click a column header to sort.</span>
      </div>
      <SurfaceNotice title="Saved views">
        {savedViewStatus === "ready"
          ? "Owner-private view configuration only. No patient data or export is saved."
          : savedViewStatus === "unauthorized"
            ? "Save view unavailable outside an authorized unit or session."
            : savedViewStatus === "stale"
              ? "Save not confirmed. Reload views before any further write."
              : savedViewStatus === "unavailable"
                ? "Views unavailable. Reload before saving."
                : savedViewStatus === "saving"
                  ? "Saving…"
                  : "Loading views…"}
      </SurfaceNotice>
      {shareStatus === "stale" ? (
        <p role="status">
          Sharing unavailable. Reload views before continuing.
        </p>
      ) : null}
      {shares &&
      selectedView?.id === shares.id &&
      savedViewStatus === "ready" ? (
        <SurfaceFieldset
          legend="Named-user sharing"
          note="Exact user IDs only. Sharing grants view configuration, not patient rows, export, or underlying unit permission."
        >
          <label htmlFor="conversion-share-ids">
            Recipient IDs (one per line; replacement list)
          </label>
          <textarea
            id="conversion-share-ids"
            value={shareDraft}
            onChange={(event) => onShareDraft(event.target.value)}
            disabled={shareStatus === "saving"}
            rows={Math.max(3, shares.sharedWithUserIds.length + 1)}
          />
          {removedRecipients.length > 0 ? (
            <label>
              <input
                type="checkbox"
                checked={confirmRemoval}
                onChange={(event) => onConfirmRemoval(event.target.checked)}
                disabled={shareStatus === "saving"}
              />
              Confirm removal of: {removedRecipients.join(", ")}
            </label>
          ) : null}
          <button
            type="button"
            onClick={onSaveShares}
            disabled={
              shareStatus !== "ready" ||
              !recipientsValid ||
              (removedRecipients.length > 0 && !confirmRemoval)
            }
          >
            Replace recipients
          </button>
          {!recipientsValid ? (
            <p role="alert">
              Enter up to 20 unique exact user IDs, one per line; do not include
              yourself.
            </p>
          ) : null}
          <p role="status">
            {shareStatus === "ready"
              ? `Currently shared with: ${shares.sharedWithUserIds.join(", ") || "nobody"}.`
              : shareStatus}
          </p>
        </SurfaceFieldset>
      ) : null}
      <SurfaceFieldset
        legend="Shared with me"
        note="Owner attribution; Apply refreshes the selected view and changes Admission configuration only."
      >
        <SurfaceSelectField
          id="conv-shared-sel"
          label="Shared with me"
          description="Select a view shared by a named owner."
          disabled={sharedStatus !== "ready"}
          options={[
            { value: "", label: "Choose shared view" },
            ...sharedViews.map((view) => ({
              value: `${view.ownerUserId}:${view.id}`,
              label: `${view.name} — ${view.ownerUserId}`,
            })),
          ]}
          value={
            sharedSelected
              ? `${sharedSelected.ownerUserId}:${sharedSelected.id}`
              : ""
          }
          onChange={onSelectShared}
        />
        <button
          disabled={!sharedSelected || sharedStatus !== "ready"}
          type="button"
          onClick={onApplyShared}
        >
          Apply shared view
        </button>
        <button type="button" onClick={onReloadShared}>
          Reload shared views
        </button>
        <p role="status">
          {sharedStatus === "ready"
            ? `${sharedViews.length} shared views available.`
            : sharedStatus === "unauthorized"
              ? "Shared views unavailable outside an authorized unit or session."
              : sharedStatus === "stale"
                ? "Shared view changed or access revoked. Reload before applying."
                : sharedStatus === "unavailable"
                  ? "Shared views unavailable. Reload before applying."
                  : sharedStatus === "applying"
                    ? "Applying shared view…"
                    : "Loading shared views…"}
        </p>
      </SurfaceFieldset>
      <ConversionReportTable
        hiddenColumns={hiddenColumns}
        isChooserOpen={isChooserOpen}
        onSort={onSort}
        onToggleColumn={onToggleColumn}
        rows={demo.reportRows}
        sortDirection={sortDirection}
        sortKey={sortKey}
      />
      <div hidden={!isChooserOpen}>
        <SurfaceFieldset
          legend="View draft"
          note="Reset restores columns and sort; current date and payor stay unchanged. Applying a saved view changes date and payor in the URL."
        >
          <SurfaceInputField
            description="Name for a new view or rename the selected view."
            id="conv-tpl-name"
            label="Name this view"
            maxLength={40}
            placeholder="Name this view"
            value={conversionTemplateName}
            onChange={onTemplateNameChange}
          />
          <div className="surface-form-field surface-form-field--action">
            <span className="surface-form-field__label">Local reset</span>
            <button type="button" onClick={onResetColumnsDraft}>
              Reset (all columns)
            </button>
            <p className="surface-form-field__description">
              Restores columns and sort. Date and payor remain current.
            </p>
          </div>
          <div className="surface-form-field surface-form-field--action">
            <span className="surface-form-field__label">Governed save</span>
            <button
              disabled={!canWrite || !conversionTemplateName.trim()}
              type="button"
              onClick={() => onSaveView(false)}
            >
              Save new view
            </button>
            <button
              disabled={
                !canWrite || !selectedView || !conversionTemplateName.trim()
              }
              type="button"
              onClick={() => onSaveView(true)}
            >
              Update selected view
            </button>
            <p className="surface-form-field__description">
              Writes require a confirmed response; reload after a conflict or
              uncertain result.
            </p>
          </div>
        </SurfaceFieldset>
      </div>

      <div className="surface-grid surface-grid--split">
        <MetricCardButton
          description="Open the source loss detail shell in a safe unavailable state."
          onClick={() => onOpenModal("leadlost")}
          title="Lead Lost Details"
          tone="red"
        />
        <MetricCardButton
          description="Open the source lead-source shell in a safe unavailable state."
          onClick={() => onOpenModal("leadsource")}
          title="Lead Source"
        />
      </div>
    </>
  );
}

export function OppPanel({
  oppDepartment,
  oppFulfilment,
  demo,
  onOpenModal,
  onDepartmentChange,
  onFulfilmentChange,
}: {
  oppDepartment: string;
  oppFulfilment: string;
  demo: ConversionDemo;
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
  onDepartmentChange: (value: string) => void;
  onFulfilmentChange: (value: string) => void;
}) {
  return (
    <>
      <SectionTitle title="OPP conversion report" />
      <SurfaceFieldset
        legend="Report filters"
        note="Department inventory is governed elsewhere. Draft filters do not fetch or persist."
      >
        <SurfaceSelectField
          description="Governed department inventory unavailable."
          disabled
          id="opp-dept"
          label="Department"
          options={[{ value: "", label: "All" }]}
          value={oppDepartment}
          onChange={onDepartmentChange}
        />
        <SurfaceSelectField
          description="Draft only. Preview remains schema-only."
          id="opp-ful"
          label="Fulfilment"
          options={[...OPP_FULFILMENT_OPTIONS]}
          value={oppFulfilment}
          onChange={onFulfilmentChange}
        />
      </SurfaceFieldset>
      <div className="surface-grid surface-grid--metrics">
        {[
          { title: "OPD Billed", value: formatCount(demo.opp.billed) },
          { title: "Rx Issued", value: formatCount(demo.opp.rxIssued) },
          {
            title: "Filled In-house",
            value: formatCount(demo.opp.filledInHouse),
          },
          {
            title: "OP to OPP %",
            value: formatPct((demo.opp.filledInHouse / demo.opp.billed) * 100),
          },
          {
            title: "Filled Outside",
            value: formatCount(demo.opp.filledOutside),
          },
        ].map(({ title, value }, index) => (
          <ReadOnlyMetricCard
            key={title}
            description="Sandbox OPP metric for the selected window."
            title={title}
            value={value}
            tone={
              index === 1 || index === 2
                ? "teal"
                : index === 3
                  ? "amber"
                  : index === 4
                    ? "red"
                    : "default"
            }
          />
        ))}
      </div>

      <div className="surface-inline-card">
        <div>
          <p className="surface-inline-card__eyebrow">Pharmacy Actuals</p>
          <h4>HIS</h4>
          <p>
            Pharmacy revenue, average basket, and leakage rows are not
            connected.
          </p>
        </div>
        <button type="button" onClick={() => onOpenModal("oppleak")}>
          Why scripts leak outside
        </button>
      </div>

      <div className="surface-grid surface-grid--split">
        <article className="surface-chart-card">
          <h3>In-house vs Outside fulfilment</h3>
          <DemoTrendList
            points={[
              {
                label: "In-house",
                value: formatCount(demo.opp.filledInHouse),
                share: Math.round(
                  (demo.opp.filledInHouse / demo.opp.rxIssued) * 100,
                ),
              },
              {
                label: "Outside",
                value: formatCount(demo.opp.filledOutside),
                share: Math.round(
                  (demo.opp.filledOutside / demo.opp.rxIssued) * 100,
                ),
              },
            ]}
          />
        </article>
        <article className="surface-chart-card">
          <h3>OP to OPP % by department</h3>
          <DemoTrendList
            points={demo.reportRows.slice(0, 5).map((row) => ({
              label: row.department,
              value: formatPct(
                row.billed > 0 ? (row.captured / row.billed) * 60 : 0,
              ),
              share: Math.round(
                row.billed > 0 ? (row.captured / row.billed) * 60 : 0,
              ),
            }))}
          />
        </article>
      </div>
    </>
  );
}

function ServicePlaceholder({ label }: { label: string }) {
  return (
    <article className="surface-chart-card">
      <h3>{label}</h3>
      <EmptyState
        description="The v20 layout is preserved, but the selected service dataset is not connected in this worktree."
        title="No data"
      />
    </article>
  );
}

export function ConversionSurface({
  state,
  mode,
  onModeChange,
  petEnabled = false,
  savedViewScope = null,
  ownerUserId = null,
  onStateChange,
  onSessionExpired,
}: {
  state: ShellUrlState;
  mode?: FeatureViewMode;
  onModeChange?: (mode: FeatureViewMode) => void;
  petEnabled?: boolean;
  savedViewScope?: GovernedScope | null;
  ownerUserId?: string | null;
  onStateChange?: (patch: Partial<ShellUrlState>) => void;
  onSessionExpired?: () => void;
}) {
  const [localMode, setLocalMode] = useState<FeatureViewMode>("pit");
  const [activeTab, setActiveTab] = useState<ConversionTabKey>("admission");
  // ponytail: synthetic sandbox data until real governed sources are wired.
  const demo = buildConversionDemo(state);
  const [draft, setDraft] = useState(() => createInitialReportsDraft(state));
  const draftScopeKey = getGovernedDraftScopeKey(state);
  const [hiddenColumns, setHiddenColumns] = useState(
    createInitialConversionColumnsState,
  );
  const [sortState, setSortState] = useState(createInitialConversionSortState);
  const [isChooserOpen, setIsChooserOpen] = useState(false);
  const [modalKey, setModalKey] = useState<
    keyof typeof CONVERSION_MODAL_REGISTRY | null
  >(null);
  const tabPrefix = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const petHadFocus = useRef(false);
  const [savedViews, setSavedViews] = useState<ConversionSavedView[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [savedViewStatus, setSavedViewStatus] = useState<
    "loading" | "ready" | "saving" | "unavailable" | "unauthorized" | "stale"
  >(savedViewScope && ownerUserId ? "loading" : "unauthorized");
  const pendingWrite = useRef(false);
  const [sharedViews, setSharedViews] = useState<ConversionSavedView[]>([]);
  const [sharedSelectedKey, setSharedSelectedKey] = useState("");
  const [sharedStatus, setSharedStatus] = useState<
    "loading" | "ready" | "applying" | "unavailable" | "unauthorized" | "stale"
  >("loading");
  const [shares, setShares] = useState<ConversionSavedViewShareState | null>(
    null,
  );
  const [shareDraft, setShareDraft] = useState("");
  const [shareStatus, setShareStatus] = useState<"ready" | "saving" | "stale">(
    "ready",
  );
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const shareController = useRef<AbortController | null>(null);
  const sharedController = useRef<AbortController | null>(null);
  const scopeKeyRef = useRef("");
  const loadController = useRef<AbortController | null>(null);
  const writeController = useRef<AbortController | null>(null);
  const scopeKey = JSON.stringify([
    savedViewScope?.orgId,
    savedViewScope?.clusterId,
    savedViewScope?.unitId,
    ownerUserId,
  ]);
  scopeKeyRef.current = scopeKey;
  const inCurrentScope = (view: ConversionSavedView) =>
    view.scope.orgId === savedViewScope?.orgId &&
    view.scope.clusterId === savedViewScope?.clusterId &&
    view.scope.unitId === savedViewScope?.unitId;
  const ownerViews = savedViews.filter(
    (view) => inCurrentScope(view) && view.ownerUserId === ownerUserId,
  );
  const recipientViews = sharedViews.filter(
    (view) => inCurrentScope(view) && view.ownerUserId !== ownerUserId,
  );
  const selectedView =
    ownerViews.find((view) => view.id === selectedId) ?? null;
  const sharedSelected =
    recipientViews.find(
      (view) => `${view.ownerUserId}:${view.id}` === sharedSelectedKey,
    ) ?? null;
  const enteredRecipients = shareDraft === "" ? [] : shareDraft.split("\n");
  const recipientsValid =
    ConversionSavedViewShareUpdateSchema.safeParse({
      expectedVersion: shares?.version,
      sharedWithUserIds: enteredRecipients,
    }).success && !enteredRecipients.includes(ownerUserId ?? "");
  const removedRecipients =
    shares?.sharedWithUserIds.filter((id) => !enteredRecipients.includes(id)) ??
    [];
  const applyConfig = (view: ConversionSavedView) => {
    setHiddenColumns(new Set(view.config.hiddenColumns));
    setSortState({ ...view.config.sort });
    setDraft((current) => ({ ...current, conversionTemplateName: view.name }));
    onStateChange?.({
      datePreset: view.config.datePreset,
      from: view.config.from,
      to: view.config.to,
      period: "CUSTOM",
      filterPayor: view.config.filterPayor,
    });
  };
  const closeShares = () => {
    shareController.current?.abort();
    setShares(null);
    setShareDraft("");
    setConfirmRemoval(false);
    setShareStatus("ready");
  };
  const reloadShared = async () => {
    sharedController.current?.abort();
    const controller = new AbortController();
    sharedController.current = controller;
    setSharedViews([]);
    setSharedSelectedKey("");
    if (!savedViewScope || !ownerUserId) {
      setSharedStatus("unauthorized");
      return;
    }
    setSharedStatus("loading");
    const key = scopeKey;
    const result = await listConversionSharedViews(
      savedViewScope,
      ownerUserId,
      fetch,
      controller.signal,
    );
    if (controller.signal.aborted || key !== scopeKeyRef.current) return;
    if (result.status === "ok") {
      setSharedViews(result.views);
      setSharedStatus("ready");
    } else {
      setSharedStatus(
        result.status === "unauthenticated" || result.status === "forbidden"
          ? "unauthorized"
          : "unavailable",
      );
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };

  const reloadViews = async () => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setSavedViews([]);
    setSelectedId("");
    closeShares();
    if (!savedViewScope || !ownerUserId) {
      setSavedViewStatus("unauthorized");
      return;
    }
    setSavedViewStatus("loading");
    const result = await listConversionSavedViews(
      savedViewScope,
      ownerUserId,
      fetch,
      controller.signal,
    );
    if (controller.signal.aborted || scopeKey !== scopeKeyRef.current) return;
    if (result.status === "ok") {
      setSavedViews(result.views);
      setSavedViewStatus("ready");
    } else {
      setSavedViewStatus(
        result.status === "unauthenticated" || result.status === "forbidden"
          ? "unauthorized"
          : "unavailable",
      );
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };
  useEffect(() => {
    pendingWrite.current = false;
    void reloadViews();
    void reloadShared();
    return () => {
      loadController.current?.abort();
      writeController.current?.abort();
      shareController.current?.abort();
      sharedController.current?.abort();
    };
  }, [scopeKey]);

  const saveView = async (update: boolean) => {
    if (
      pendingWrite.current ||
      savedViewStatus !== "ready" ||
      scopeKey !== scopeKeyRef.current ||
      !savedViewScope ||
      !ownerUserId ||
      (update && !selectedView)
    )
      return;
    const name = draft.conversionTemplateName.trim();
    const input = {
      name,
      config: {
        tab: "admission" as const,
        hiddenColumns: [...hiddenColumns].filter(
          (key): key is Exclude<ConversionColumnKey, "department"> =>
            key !== "department",
        ),
        sort: sortState,
        datePreset: state.datePreset,
        from: state.from,
        to: state.to,
        filterPayor: state.filterPayor,
      },
    };
    pendingWrite.current = true;
    const controller = new AbortController();
    writeController.current = controller;
    setSavedViewStatus("saving");
    const result = await writeConversionSavedView(
      savedViewScope,
      ownerUserId,
      input,
      fetch,
      update ? selectedView! : undefined,
      controller.signal,
    );
    if (controller.signal.aborted || scopeKey !== scopeKeyRef.current) return;
    pendingWrite.current = false;
    closeShares();
    if (result.status === "ok") {
      setSavedViews((current) => [
        ...current.filter((view) => view.id !== result.view.id),
        result.view,
      ]);
      setSelectedId(result.view.id);
      setSavedViewStatus("ready");
    } else {
      setSavedViews([]);
      setSelectedId("");
      setSavedViewStatus(
        result.status === "unauthenticated" || result.status === "forbidden"
          ? "unauthorized"
          : "stale",
      );
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };

  const openShares = async () => {
    if (
      !selectedView ||
      !savedViewScope ||
      !ownerUserId ||
      savedViewStatus !== "ready" ||
      scopeKey !== scopeKeyRef.current
    )
      return;
    closeShares();
    const controller = new AbortController();
    shareController.current = controller;
    const key = scopeKey;
    const id = selectedView.id;
    const result = await readConversionSavedViewShares(
      savedViewScope,
      ownerUserId,
      selectedView,
      fetch,
      controller.signal,
    );
    if (
      controller.signal.aborted ||
      key !== scopeKeyRef.current ||
      id !== selectedId
    )
      return;
    if (result.status === "ok") {
      setShares(result.shares);
      setShareDraft(result.shares.sharedWithUserIds.join("\n"));
      setShareStatus("ready");
    } else {
      setShareStatus("stale");
      if (
        result.status === "unauthenticated" ||
        result.status === "forbidden"
      ) {
        setSavedViews([]);
        setSelectedId("");
        setSavedViewStatus("unauthorized");
      }
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };
  const saveShares = async () => {
    if (
      !shares ||
      !selectedView ||
      !savedViewScope ||
      !ownerUserId ||
      !recipientsValid ||
      scopeKey !== scopeKeyRef.current ||
      shareStatus !== "ready" ||
      pendingWrite.current ||
      shares.id !== selectedView.id ||
      shares.version !== selectedView.version ||
      (removedRecipients.length > 0 && !confirmRemoval)
    )
      return;
    const controller = new AbortController();
    shareController.current = controller;
    const key = scopeKey;
    pendingWrite.current = true;
    setShareStatus("saving");
    const result = await writeConversionSavedViewShares(
      savedViewScope,
      ownerUserId,
      shares,
      enteredRecipients,
      fetch,
      controller.signal,
    );
    if (controller.signal.aborted || key !== scopeKeyRef.current) return;
    pendingWrite.current = false;
    if (result.status === "ok") {
      setShares(result.shares);
      setShareDraft(result.shares.sharedWithUserIds.join("\n"));
      setConfirmRemoval(false);
      setShareStatus("ready");
      setSavedViews((current) =>
        current.map((view) =>
          view.id === result.shares.id
            ? {
                ...view,
                version: result.shares.version,
                updatedAt: result.shares.updatedAt,
              }
            : view,
        ),
      );
    } else {
      closeShares();
      setSavedViews([]);
      setSelectedId("");
      setSavedViewStatus(
        result.status === "unauthenticated" || result.status === "forbidden"
          ? "unauthorized"
          : "stale",
      );
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };
  const applyShared = async () => {
    if (
      !sharedSelected ||
      !savedViewScope ||
      !ownerUserId ||
      sharedStatus !== "ready" ||
      scopeKey !== scopeKeyRef.current
    )
      return;
    const controller = new AbortController();
    sharedController.current = controller;
    const key = scopeKey;
    const selected = sharedSelected;
    setSharedStatus("applying");
    const result = await readConversionSharedView(
      savedViewScope,
      ownerUserId,
      selected,
      fetch,
      controller.signal,
    );
    if (controller.signal.aborted || key !== scopeKeyRef.current) return;
    if (result.status === "ok") {
      applyConfig(result.view);
      setSharedStatus("ready");
    } else {
      setSharedViews([]);
      setSharedSelectedKey("");
      setSharedStatus(
        result.status === "unauthenticated" || result.status === "forbidden"
          ? "unauthorized"
          : "stale",
      );
      if (result.status === "unauthenticated") onSessionExpired?.();
    }
  };

  const modal = modalKey ? CONVERSION_MODAL_REGISTRY[modalKey] : null;
  const tabs = petEnabled
    ? CONVERSION_TABS
    : CONVERSION_TABS.filter((tab) => tab.key !== "pet-ct");
  const selectedTab =
    !petEnabled && activeTab === "pet-ct" ? "admission" : activeTab;

  useEffect(() => {
    if (petEnabled) return;
    if (activeTab === "pet-ct") setActiveTab("admission");
    if (petHadFocus.current) {
      tabRefs.current.admission?.focus();
      petHadFocus.current = false;
    }
  }, [petEnabled, activeTab]);
  useEffect(() => {
    setDraft(createInitialReportsDraft(state));
    setHiddenColumns(createInitialConversionColumnsState());
  }, [draftScopeKey]);

  const content = (() => {
    switch (selectedTab) {
      case "admission":
        return (
          <AdmissionPanel
            conversionTemplateName={draft.conversionTemplateName}
            demo={demo}
            shellState={state}
            hiddenColumns={hiddenColumns}
            isChooserOpen={isChooserOpen}
            mode={mode ?? localMode}
            onModeChange={onModeChange ?? setLocalMode}
            savedViews={ownerViews}
            sharedViews={recipientViews}
            sharedSelected={sharedSelected}
            sharedStatus={sharedStatus}
            onSelectShared={(key) => {
              sharedController.current?.abort();
              setSharedSelectedKey(key);
            }}
            onApplyShared={() => {
              void applyShared();
            }}
            onReloadShared={() => {
              void reloadShared();
            }}
            shares={shares}
            shareDraft={shareDraft}
            shareStatus={shareStatus}
            recipientsValid={recipientsValid}
            removedRecipients={removedRecipients}
            confirmRemoval={confirmRemoval}
            onOpenShares={() => {
              void openShares();
            }}
            onShareDraft={(value) => {
              setShareDraft(value);
              setConfirmRemoval(false);
            }}
            onConfirmRemoval={setConfirmRemoval}
            onSaveShares={() => {
              void saveShares();
            }}
            selectedView={selectedView}
            savedViewStatus={savedViewStatus}
            canWrite={savedViewStatus === "ready" && !pendingWrite.current}
            onReloadViews={() => {
              if (!pendingWrite.current) void reloadViews();
            }}
            onSelectView={(id) => {
              closeShares();
              setSelectedId(id);
              setDraft((current) => ({
                ...current,
                conversionTemplateName:
                  ownerViews.find((view) => view.id === id)?.name ?? "",
              }));
            }}
            onApplyView={() => {
              if (
                !selectedView ||
                savedViewStatus !== "ready" ||
                scopeKey !== scopeKeyRef.current
              )
                return;
              applyConfig(selectedView);
            }}
            onSaveView={(update) => {
              void saveView(update);
            }}
            onOpenModal={setModalKey}
            onResetColumnsDraft={() => {
              setDraft((current) => ({
                ...current,
                conversionTemplateName: "",
              }));
              setHiddenColumns(createInitialConversionColumnsState());
              setSortState(createInitialConversionSortState());
              setSelectedId("");
            }}
            onTemplateNameChange={(value) =>
              setDraft((current) => ({
                ...current,
                conversionTemplateName: sanitizeDraftText(value, 40),
              }))
            }
            onSort={(column) =>
              setSortState((current) => toggleSortDirection(current, column))
            }
            onToggleChooser={() => setIsChooserOpen((open) => !open)}
            onToggleColumn={(column) =>
              setHiddenColumns((current) =>
                toggleConversionColumn(current, column),
              )
            }
            sortDirection={sortState.direction}
            sortKey={sortState.key}
          />
        );
      case "opp":
        return (
          <OppPanel
            oppDepartment={draft.oppDepartment}
            oppFulfilment={draft.oppFulfilment}
            demo={demo}
            onDepartmentChange={(value) =>
              setDraft((current) => ({
                ...current,
                oppDepartment: value,
              }))
            }
            onFulfilmentChange={(value) =>
              setDraft((current) => ({
                ...current,
                oppFulfilment:
                  value as (typeof OPP_FULFILMENT_OPTIONS)[number]["value"],
              }))
            }
            onOpenModal={setModalKey}
          />
        );
      case "service":
        return <ServicePlaceholder label="Service" />;
      case "linac":
        return <ServicePlaceholder label="Conversion - LINAC" />;
      case "pet-ct":
        return <ServicePlaceholder label="Conversion - PET-CT" />;
      case "ct-scan":
        return <ServicePlaceholder label="Conversion - CT-Scan" />;
      case "mri":
        return <ServicePlaceholder label="Conversion - MRI" />;
    }
  })();
  const activeTabIndex = tabs.findIndex((tab) => tab.key === selectedTab);

  const focusTab = (key: ConversionTabKey) => {
    if (typeof window === "undefined") {
      queueMicrotask(() => {
        tabRefs.current[key]?.focus();
      });
      return;
    }

    window.requestAnimationFrame(() => {
      tabRefs.current[key]?.focus();
    });
  };

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="page-title"
    >
      <div
        className="surface-tabs"
        aria-label="Conversion service tabs"
        role="tablist"
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            ref={(element) => {
              tabRefs.current[tab.key] = element;
            }}
            aria-controls={`${tabPrefix}-${tab.key}-panel`}
            aria-selected={selectedTab === tab.key}
            className={selectedTab === tab.key ? "on" : undefined}
            id={`${tabPrefix}-${tab.key}-tab`}
            role="tab"
            tabIndex={selectedTab === tab.key ? 0 : -1}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            onFocus={() => {
              if (tab.key === "pet-ct") petHadFocus.current = true;
            }}
            onBlur={() => {
              if (tab.key === "pet-ct") petHadFocus.current = false;
            }}
            onKeyDown={(event) => {
              let nextKey: ConversionTabKey | null = null;

              if (event.key === "ArrowRight") {
                nextKey = tabs[(activeTabIndex + 1) % tabs.length]?.key ?? null;
              } else if (event.key === "ArrowLeft") {
                nextKey =
                  tabs[(activeTabIndex - 1 + tabs.length) % tabs.length]?.key ??
                  null;
              } else if (event.key === "Home") {
                nextKey = tabs[0]?.key ?? null;
              } else if (event.key === "End") {
                nextKey = tabs[tabs.length - 1]?.key ?? null;
              }

              if (!nextKey) {
                return;
              }

              event.preventDefault();
              setActiveTab(nextKey);
              focusTab(nextKey);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab) => {
        const isActive = selectedTab === tab.key;

        return (
          <div
            key={tab.key}
            aria-labelledby={`${tabPrefix}-${tab.key}-tab`}
            hidden={!isActive}
            id={`${tabPrefix}-${tab.key}-panel`}
            role="tabpanel"
            tabIndex={isActive ? 0 : undefined}
          >
            {isActive ? content : null}
          </div>
        );
      })}
      <SurfaceDialog modal={modal} onClose={() => setModalKey(null)} />
    </section>
  );
}
