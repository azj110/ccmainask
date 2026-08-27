import { useEffect, useId, useRef, useState } from "react";

export function sanitizeTooltipText(value: string): string {
  return Array.from(value, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? " " : character;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

export function HelpTooltip({ label, text }: { label: string; text: string }) {
  const tooltipId = useId();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const sanitizedText = sanitizeTooltipText(text);
  const describedBy = isOpen ? tooltipId : undefined;

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") {
      return;
    }

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target;

      if (!(target instanceof Node) || rootRef.current?.contains(target)) {
        return;
      }

      setIsOpen(false);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
    };
  }, [isOpen]);

  return (
    <span
      ref={rootRef}
      className="surface-help"
      onBlur={(event) => {
        const nextTarget = event.relatedTarget;

        if (
          !(nextTarget instanceof Node) ||
          !event.currentTarget.contains(nextTarget)
        ) {
          setIsOpen(false);
        }
      }}
      onFocus={() => setIsOpen(true)}
      onMouseEnter={() => setIsOpen(true)}
      onMouseLeave={() => setIsOpen(false)}
    >
      <button
        aria-describedby={describedBy}
        aria-label={`About ${label}`}
        className="surface-help__trigger"
        type="button"
        onClick={() => setIsOpen(true)}
        onKeyDown={(event) => {
          if (!isOpen || event.key !== "Escape") {
            return;
          }

          event.preventDefault();
          event.stopPropagation();
          setIsOpen(false);
          event.currentTarget.focus();
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      {isOpen ? (
        <span id={tooltipId} className="surface-help__tooltip" role="tooltip">
          {sanitizedText}
        </span>
      ) : null}
    </span>
  );
}
