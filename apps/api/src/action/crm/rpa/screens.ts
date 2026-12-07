/**
 * OCTA's screens as data (lane am-rpa, US-4.16). Each screen is a fingerprint: the address it lives at, the
 * headings and field labels it must show, and the buttons and fields the robot uses on it. Before every
 * action the robot checks the page against the fingerprint and stops if anything is missing. It never
 * guesses.
 *
 * Addresses, button names and the fields the robot touches are code (versioned with SCREEN_CATALOGUE_VERSION);
 * the headings and labels to check are versioned settings (settings-defs.ts), and the fields the robot
 * touches are always checked too. Placeholders shaped like the fake screens until OCTA's real screen
 * details arrive.
 */
import type { ScreenPage } from "./driver.js";
import { ROBOT_KEYS, type RobotScreen } from "./settings-defs.js";

export const SCREEN_CATALOGUE_VERSION = 1;

export interface ScreenSpec {
  /** Path (after the base address, without the query) the screen lives at. */
  path: RegExp;
  /** Labels the robot reads or types into: always part of the check. */
  uses: readonly string[];
}

/** Field labels, list names and button names the robot uses. */
export const UI = {
  signIn: { user: "User name", password: "Password", button: "Sign in" },
  search: { leadId: "Lead id", button: "Search", notFound: "No lead found" },
  detail: {
    leadId: "Lead id",
    slm: "Assigned SLM",
    followUp: "Follow up date",
    activity: "Activity",
    notes: "Notes",
    tasks: "Call tasks",
  },
  reference: "Reference",
  save: "Save",
  reassign: { open: "Reassign", slm: "New SLM" },
  follow_up: { open: "Set follow up", date: "Follow up date" },
  note: { open: "Add note", note: "Note", outcome: "Call outcome" },
  call_task: { open: "Create call task", slm: "SLM", due: "Due date" },
} as const;

export const SCREENS: Record<RobotScreen, ScreenSpec> = {
  sign_in: {
    path: /^\/octa\/login$/,
    uses: [UI.signIn.user, UI.signIn.password],
  },
  lead_search: { path: /^\/octa\/leads$/, uses: [UI.search.leadId] },
  lead_detail: {
    path: /^\/octa\/leads\/[^/]+$/,
    uses: [UI.detail.leadId, UI.detail.slm, UI.detail.followUp],
  },
  reassign: {
    path: /^\/octa\/leads\/[^/]+\/reassign$/,
    uses: [UI.reassign.slm, UI.reference],
  },
  follow_up: {
    path: /^\/octa\/leads\/[^/]+\/follow-up$/,
    uses: [UI.follow_up.date, UI.reference],
  },
  note: {
    path: /^\/octa\/leads\/[^/]+\/note$/,
    uses: [UI.note.note, UI.note.outcome, UI.reference],
  },
  call_task: {
    path: /^\/octa\/leads\/[^/]+\/call-task$/,
    uses: [UI.call_task.slm, UI.call_task.due, UI.reference],
  },
};

/** Where the robot starts. */
export const SIGN_IN_PATH = "/octa/login";

export interface ScreenCheck {
  headings: readonly string[];
  labels: readonly string[];
}

const words = (v: string | number) =>
  String(v)
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** The checks in force for a screen: the settings' headings and labels, plus the labels the robot uses. */
export async function screenCheck(
  setting: (key: string) => Promise<string | number>,
  screen: RobotScreen,
): Promise<ScreenCheck> {
  const [h, l] = await Promise.all([
    setting(ROBOT_KEYS.headings(screen)),
    setting(ROBOT_KEYS.labels(screen)),
  ]);
  return {
    headings: words(h),
    labels: [...new Set([...words(l), ...SCREENS[screen].uses])],
  };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The path of an address relative to the robot's base address, or null when it left the base. */
export function pathWithin(base: string, url: string): string | null {
  try {
    const b = new URL(base);
    const u = new URL(url);
    if (u.origin !== b.origin) return null;
    const root = b.pathname.replace(/\/$/, "");
    if (root && !u.pathname.startsWith(root)) return null;
    return u.pathname.slice(root.length) || "/";
  } catch {
    return null;
  }
}

export type ScreenMatch = { ok: true } | { ok: false; reason: string };

/** Whether the page is the expected screen: right address, every heading and every label present. */
export async function matchScreen(
  page: ScreenPage,
  base: string,
  screen: RobotScreen,
  check: ScreenCheck,
): Promise<ScreenMatch> {
  const path = pathWithin(base, page.url());
  if (path === null || !SCREENS[screen].path.test(path))
    return { ok: false, reason: "the address is not the expected screen's" };
  const shown = new Set((await page.headings()).map(norm));
  const missingH = check.headings.filter((h) => !shown.has(norm(h)));
  const labels = new Set((await page.labels()).map(norm));
  const missingL = check.labels.filter((l) => !labels.has(norm(l)));
  if (!missingH.length && !missingL.length) return { ok: true };
  return {
    ok: false,
    reason: [
      missingH.length ? `missing headings: ${missingH.join(", ")}` : "",
      missingL.length ? `missing labels: ${missingL.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; "),
  };
}
