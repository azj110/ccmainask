import { describe, expect, it } from "vitest";
import {
  isEditableShortcutTarget,
  shouldHandleDocumentEscape,
} from "./document-escape.js";

function targetStub(
  tagName: string,
  overrides?: Partial<{
    isContentEditable: boolean;
    closest: (selector: string) => unknown;
  }>,
) {
  return {
    tagName,
    isContentEditable: false,
    closest: () => null,
    ...overrides,
  } as EventTarget & {
    closest: (selector: string) => unknown;
    isContentEditable: boolean;
    tagName: string;
  };
}

describe("document escape shortcuts", () => {
  it("treats text-entry controls as editable shortcut targets", () => {
    expect(isEditableShortcutTarget(targetStub("input"))).toBe(true);
    expect(isEditableShortcutTarget(targetStub("textarea"))).toBe(true);
    expect(
      isEditableShortcutTarget(targetStub("div", { isContentEditable: true })),
    ).toBe(true);
    expect(isEditableShortcutTarget(targetStub("button"))).toBe(false);
  });

  it("suppresses Escape for editable targets unless explicitly allowed", () => {
    const inputTarget = targetStub("input");
    expect(
      shouldHandleDocumentEscape({
        defaultPrevented: false,
        key: "Escape",
        target: inputTarget,
      }),
    ).toBe(false);
    expect(
      shouldHandleDocumentEscape(
        {
          defaultPrevented: false,
          key: "Escape",
          target: inputTarget,
        },
        { allowEditableTarget: true },
      ),
    ).toBe(true);
  });

  it("ignores non-Escape and prevented keyboard events", () => {
    expect(
      shouldHandleDocumentEscape({
        defaultPrevented: false,
        key: "Enter",
        target: targetStub("button"),
      }),
    ).toBe(false);
    expect(
      shouldHandleDocumentEscape({
        defaultPrevented: true,
        key: "Escape",
        target: targetStub("button"),
      }),
    ).toBe(false);
  });
});
