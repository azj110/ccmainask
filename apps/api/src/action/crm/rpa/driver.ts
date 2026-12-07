/**
 * The page the OCTA robot drives (lane am-rpa). The robot only sees this interface, so its logic is tested
 * with a fake page and, on the fake OCTA screens, with a real Chromium page through `playwrightScreenPage`.
 *
 * `playwrightScreenPage` takes a structural subset of Playwright's Page, so this file imports nothing from
 * Playwright and the production bundle does not carry it. Every call names its own timeout.
 */

/** One browser page as the robot uses it. Text comes back as shown on screen. */
export interface ScreenPage {
  /** Opens an address and waits for it to load. */
  goto(url: string, timeoutMs: number): Promise<void>;
  /** The address now shown. */
  url(): string;
  /** h1-h3 texts. */
  headings(): Promise<string[]>;
  /** Form field labels and the terms of the page's detail lists. */
  labels(): Promise<string[]>;
  /** Types a value into the field with this exact label. */
  fill(label: string, value: string, timeoutMs: number): Promise<void>;
  /** Presses the button or link with this exact name and waits for the next page to load. */
  press(name: string, timeoutMs: number): Promise<void>;
  /** The value shown against a term of a detail list, or null when the term is not on the page. */
  field(term: string): Promise<string | null>;
  /** The items of the list with this accessible name (empty when there is none). */
  list(name: string): Promise<string[]>;
  /** The page's status message, if it shows one. */
  notice(): Promise<string | null>;
  screenshot(): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Opens a fresh page (a new browser context per change, so no session leaks between changes). */
export type OpenScreenPage = () => Promise<ScreenPage>;

// ---------------------------------------------------------------------------------------------
// Playwright
// ---------------------------------------------------------------------------------------------

/** The part of a Playwright Locator the robot uses. */
export interface PwLocator {
  allInnerTexts(): Promise<string[]>;
  innerText(options?: { timeout?: number }): Promise<string>;
  count(): Promise<number>;
  first(): PwLocator;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  click(options?: { timeout?: number }): Promise<void>;
}

/** The part of a Playwright Page the robot uses (a real Page is assignable to it). */
export interface PwPage {
  goto(
    url: string,
    options?: { timeout?: number; waitUntil?: "load" },
  ): Promise<unknown>;
  url(): string;
  locator(selector: string): PwLocator;
  getByLabel(text: string, options?: { exact?: boolean }): PwLocator;
  getByRole(
    role: "button" | "link" | "status",
    options?: { name?: string; exact?: boolean },
  ): PwLocator;
  waitForEvent(event: "load", options?: { timeout?: number }): Promise<unknown>;
  screenshot(options?: { fullPage?: boolean }): Promise<Uint8Array>;
  close(): Promise<void>;
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
/** Labels and names come from settings (letters, digits, spaces) or the catalogue; quotes are dropped anyway. */
const quoted = (s: string) => `"${s.replace(/["\\]/g, "")}"`;

export function playwrightScreenPage(
  page: PwPage,
  onClose?: () => Promise<void>,
): ScreenPage {
  return {
    async goto(url, timeoutMs) {
      await page.goto(url, { timeout: timeoutMs, waitUntil: "load" });
    },
    url: () => page.url(),
    headings: async () =>
      (await page.locator("h1, h2, h3").allInnerTexts()).map(tidy),
    labels: async () =>
      (await page.locator("label, dt").allInnerTexts()).map(tidy),
    async fill(label, value, timeoutMs) {
      await page
        .getByLabel(label, { exact: true })
        .first()
        .fill(value, { timeout: timeoutMs });
    },
    async press(name, timeoutMs) {
      const button = page.getByRole("button", { name, exact: true });
      const target = (await button.count())
        ? button.first()
        : page.getByRole("link", { name, exact: true }).first();
      const loaded = page.waitForEvent("load", { timeout: timeoutMs });
      await target.click({ timeout: timeoutMs });
      await loaded;
    },
    async field(term) {
      const dd = page.locator(`dt:text-is(${quoted(term)}) + dd`);
      return (await dd.count()) ? tidy(await dd.first().innerText()) : null;
    },
    list: async (name) =>
      (
        await page
          .locator(`ul[aria-label=${quoted(name)}] > li`)
          .allInnerTexts()
      ).map(tidy),
    async notice() {
      const s = page.getByRole("status");
      return (await s.count()) ? tidy(await s.first().innerText()) : null;
    },
    screenshot: () => page.screenshot({ fullPage: true }),
    async close() {
      await page.close();
      await onClose?.();
    },
  };
}
