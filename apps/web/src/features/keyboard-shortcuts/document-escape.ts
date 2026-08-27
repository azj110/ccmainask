import { useEffect } from "react";

type ShortcutTarget = EventTarget | null;

type ElementLike = {
  closest?: (selector: string) => unknown;
  isContentEditable?: boolean;
  tagName?: string;
};

type DocumentEscapeEvent = Pick<
  KeyboardEvent,
  "defaultPrevented" | "key" | "target"
>;

function asElementLike(target: ShortcutTarget): ElementLike | null {
  return typeof target === "object" && target !== null
    ? (target as ElementLike)
    : null;
}

export function isEditableShortcutTarget(target: ShortcutTarget): boolean {
  const element = asElementLike(target);

  if (!element) {
    return false;
  }

  if (element.isContentEditable) {
    return true;
  }

  const tagName = element.tagName?.toUpperCase();
  if (tagName === "INPUT" || tagName === "SELECT" || tagName === "TEXTAREA") {
    return true;
  }

  return typeof element.closest === "function"
    ? element.closest(
        "input, select, textarea, [contenteditable='true'], [contenteditable='']",
      ) != null
    : false;
}

export function shouldHandleDocumentEscape(
  event: DocumentEscapeEvent,
  options?: {
    allowEditableTarget?: boolean;
  },
): boolean {
  if (event.defaultPrevented || event.key !== "Escape") {
    return false;
  }

  if (!options?.allowEditableTarget && isEditableShortcutTarget(event.target)) {
    return false;
  }

  return true;
}

export function useDocumentEscape(
  enabled: boolean,
  onEscape: () => void,
  options?: {
    allowEditableTarget?: boolean;
  },
) {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleDocumentEscape(event, options)) {
        return;
      }

      event.preventDefault();
      onEscape();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, onEscape, options?.allowEditableTarget]);
}
