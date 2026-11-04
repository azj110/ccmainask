import { useEffect, useId, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { HelpTooltip } from "../help-tooltips/help-tooltip.js";
import { useDocumentEscape } from "../keyboard-shortcuts/document-escape.js";
import type {
  FeatureModalDefinition,
  FeatureViewMode,
} from "./feature-state.js";

export function SectionTitle({
  title,
  note,
}: {
  title: string;
  note?: string;
}) {
  return (
    <div className="sec-title">
      <h2>{title}</h2>
      <div className="rule" />
      {note ? <span className="note">{note}</span> : null}
    </div>
  );
}

export function SurfaceModeToggle({
  mode,
  onChange,
}: {
  mode: FeatureViewMode;
  onChange: (mode: FeatureViewMode) => void;
}) {
  return (
    <div className="surface-mode">
      <div className="surface-mode__toggle" role="group" aria-label="View mode">
        <button
          aria-pressed={mode === "pit"}
          className={mode === "pit" ? "on" : undefined}
          type="button"
          onClick={() => onChange("pit")}
        >
          Point in Time
        </button>
        <button
          aria-pressed={mode === "trend"}
          className={mode === "trend" ? "on" : undefined}
          type="button"
          onClick={() => onChange("trend")}
        >
          Trendline
        </button>
      </div>
    </div>
  );
}

export function SurfacePanel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="surface-panel">
      <h2 className="surface-panel__title">{title}</h2>
      {children}
    </section>
  );
}

export function MetricCardButton({
  title,
  description,
  tone = "default",
  onClick,
  value,
}: {
  title: string;
  description: string;
  tone?: "default" | "teal" | "amber" | "red";
  onClick?: () => void;
  value?: string;
}) {
  return (
    <button
      aria-label={title}
      className={`surface-card surface-card--${tone}`}
      type="button"
      onClick={onClick}
    >
      <span className="surface-card__eyebrow">
        {value ? "Sandbox" : "Not connected"}
      </span>
      <span className="surface-card__title">{title}</span>
      <span className="surface-card__value">{value ?? "Not configured"}</span>
      <span className="surface-card__description">{description}</span>
    </button>
  );
}

export function ReadOnlyMetricCard({
  title,
  description,
  tone = "default",
  helpText,
  value,
}: {
  title: string;
  description: string;
  tone?: "default" | "teal" | "amber" | "red";
  helpText?: string;
  value?: string;
}) {
  return (
    <article className={`surface-card surface-card--${tone}`}>
      <p className="surface-card__eyebrow">
        {value ? "Sandbox" : "Not connected"}
      </p>
      <h3 className="surface-card__title">
        {title}
        {helpText ? <HelpTooltip label={title} text={helpText} /> : null}
      </h3>
      <p className="surface-card__value">{value ?? "Not configured"}</p>
      <p className="surface-card__description">{description}</p>
    </article>
  );
}

// ponytail: synthetic sandbox chart stand-in until a real chart source is wired.
export function DemoTrendList({
  points,
}: {
  points: Array<{ label: string; value: string; share: number }>;
}) {
  return (
    <ul className="surface-demo-trend">
      {points.map((point) => (
        <li key={point.label}>
          <span>{point.label}</span>
          <span
            aria-hidden="true"
            className="surface-demo-trend__bar"
            style={{ width: `${point.share}%` }}
          />
          <b>{point.value}</b>
        </li>
      ))}
    </ul>
  );
}

export function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="surface-empty" role="status">
      <b>{title}</b>
      <span>{description}</span>
    </div>
  );
}

export function SurfaceNotice({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <aside className="surface-notice" role="note">
      <b>{title}</b>
      <div>{children}</div>
    </aside>
  );
}

export function SurfaceFieldset({
  legend,
  note,
  children,
}: {
  legend: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="surface-fieldset">
      <legend>{legend}</legend>
      {note ? <p className="surface-fieldset__note">{note}</p> : null}
      <div className="surface-form-grid">{children}</div>
    </fieldset>
  );
}

export function SurfaceField({
  inputId,
  label,
  description,
  children,
}: {
  inputId: string;
  label: string;
  description?: string;
  children: ReactNode;
}) {
  const descriptionId = description ? `${inputId}-desc` : undefined;

  return (
    <div className="surface-form-field">
      <label htmlFor={inputId}>{label}</label>
      {children}
      {description ? (
        <p className="surface-form-field__description" id={descriptionId}>
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function SurfaceSelectField({
  id,
  label,
  value,
  options,
  description,
  disabled = false,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  description?: string;
  disabled?: boolean;
  onChange?: (value: string) => void;
}) {
  const descriptionId = description ? `${id}-desc` : undefined;

  return (
    <SurfaceField description={description} inputId={id} label={label}>
      <select
        aria-describedby={descriptionId}
        disabled={disabled}
        id={id}
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      >
        {options.map((option) => (
          <option
            key={`${id}-${option.value}-${option.label}`}
            value={option.value}
          >
            {option.label}
          </option>
        ))}
      </select>
    </SurfaceField>
  );
}

export function SurfaceInputField({
  id,
  label,
  value,
  description,
  placeholder,
  inputMode,
  maxLength,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  description?: string;
  placeholder?: string;
  inputMode?: "decimal" | "numeric" | "text";
  maxLength?: number;
  onChange?: (value: string) => void;
}) {
  const descriptionId = description ? `${id}-desc` : undefined;

  return (
    <SurfaceField description={description} inputId={id} label={label}>
      <input
        aria-describedby={descriptionId}
        id={id}
        inputMode={inputMode}
        maxLength={maxLength}
        placeholder={placeholder}
        type="text"
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      />
    </SurfaceField>
  );
}

export function TableShell({
  columns,
  emptyMessage,
  children,
}: {
  columns: ReactNode[];
  emptyMessage: string;
  children?: ReactNode;
}) {
  return (
    <div className="tbl-wrap surface-table-wrap">
      <table className="surface-table">
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {children ?? (
            <tr>
              <td className="surface-table__empty" colSpan={columns.length}>
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function ExpandableUnavailableRow({
  buttonLabel,
  description,
  isOpen,
  onToggle,
  colSpan,
}: {
  buttonLabel: string;
  description: string;
  isOpen: boolean;
  onToggle: () => void;
  colSpan: number;
}) {
  return (
    <>
      <tr className="matrix-row surface-drill-row" onClick={onToggle}>
        <td colSpan={colSpan}>
          <button
            aria-expanded={isOpen}
            className="surface-drill-row__button"
            type="button"
            onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
              event.stopPropagation();
              onToggle();
            }}
          >
            <span aria-hidden="true" className="surface-drill-row__caret">
              {isOpen ? "v" : ">"}
            </span>
            {buttonLabel}
          </button>
        </td>
      </tr>
      {isOpen ? (
        <tr className="drill-row">
          <td className="surface-table__empty" colSpan={colSpan}>
            {description}
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function SurfaceDialog({
  modal,
  onClose,
}: {
  modal: FeatureModalDefinition | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useDocumentEscape(Boolean(modal), onClose, { allowEditableTarget: true });

  useEffect(() => {
    if (!modal) {
      return;
    }

    returnFocusRef.current = document.activeElement as HTMLElement | null;

    const dialog = dialogRef.current;
    const focusTarget =
      dialog?.querySelector<HTMLElement>("[data-autofocus='true']") ??
      closeRef.current;
    focusTarget?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog) {
        return;
      }

      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ),
      ).filter((candidate) => !candidate.hasAttribute("disabled"));

      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      queueMicrotask(() => {
        returnFocusRef.current?.focus();
      });
    };
  }, [modal]);

  if (!modal) {
    return null;
  }

  return (
    <div
      className="surface-dialog__backdrop"
      onMouseDown={(event: ReactMouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        aria-describedby={subtitleId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="surface-dialog"
        role="dialog"
      >
        <div className="surface-dialog__header">
          <div>
            <h2 id={titleId}>{modal.title}</h2>
            <p id={subtitleId}>{modal.subtitle}</p>
          </div>
          <button
            ref={closeRef}
            aria-label="Close dialog"
            className="surface-dialog__close"
            type="button"
            onClick={onClose}
          >
            x
          </button>
        </div>
        <div className="surface-dialog__body">
          <div className="surface-dialog__callout">
            <b>{modal.bodyTitle}</b>
            <p>{modal.description}</p>
          </div>
          <div className="surface-dialog__actions">
            <button data-autofocus="true" type="button" onClick={onClose}>
              Close
            </button>
            {modal.actionLabel ? (
              <button disabled type="button">
                {modal.actionLabel} unavailable
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
