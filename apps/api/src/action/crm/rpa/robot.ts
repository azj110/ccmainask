/**
 * The OCTA robot (lane am-rpa, PRD Phase 4 US-4.6, US-4.16). When OCTA's API fails, the adapter can make a
 * CRM change through OCTA's own screens. The robot is an `OctaCrm` with route "robot", so the adapter's
 * tools do not change.
 *
 * One change at a time, each in a fresh page: sign in, open the lead, check the change's ref is not already
 * on the lead (a repeat is a no-op), make the change, read the record back and keep a screenshot. Every
 * step has a timeout (`crm.robot.action_timeout_seconds`), and the whole change stays inside the adapter's
 * timeout. Before every action the page is checked against the screen catalogue (screens.ts); a screen it
 * does not recognise stops the run, keeps a screenshot as evidence (a reference in the locked record) and
 * fails the attempt, so the adapter raises a ticket. It never guesses.
 *
 * Safety: the base address must be localhost (fake screens only) until the owner approves a real OCTA
 * address; the master switch `crm.robot.enabled` is off by default; the service login comes from an
 * injected secret source by the name in `crm.robot.login_name`, never from settings or `.env`. Ids and
 * SLM names only reach the record: never a patient name, phone or UHID, and never page text.
 */
import { createHash } from "node:crypto";
import type { LockedRecord } from "../../contracts.js";
import type { ToolsDeps } from "../../tools/deps.js";
import { settingValue } from "../../tools/settings-read.js";
import {
  OctaError,
  shows,
  type OctaCrm,
  type OctaLeadRecord,
  type OctaWrite,
} from "../octa-api.js";
import { CRM_KEYS } from "../settings-defs.js";
import type { OpenScreenPage, ScreenPage } from "./driver.js";
import {
  SCREENS,
  SIGN_IN_PATH,
  UI,
  matchScreen,
  pathWithin,
  screenCheck,
} from "./screens.js";
import { ROBOT_KEYS, type RobotScreen } from "./settings-defs.js";

export const ROBOT_ACTOR = "system:crm-robot";

/** The robot's OCTA service login, from the secret store; null when there is none. */
export type RobotLogin = (
  name: string,
) => Promise<{ user: string; password: string } | null>;

/** Keeps a screenshot and answers a reference to it (the bytes never go into the record). */
export type EvidenceStore = (shot: {
  bytes: Uint8Array;
  ref: string;
  step: string;
  at: string;
}) => Promise<string>;

export interface RobotDeps {
  /** OCTA's base address. Localhost only in this lane. */
  baseUrl: string;
  openPage: OpenScreenPage;
  login: RobotLogin;
  settings: Pick<ToolsDeps, "settings">["settings"];
  evidence: EvidenceStore;
  locked: LockedRecord;
  now?: () => Date;
  log?: (e: Record<string, unknown>) => void;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Throws unless the address is http(s) on this machine: the robot never points at a real OCTA here. */
export function assertLocalOnly(baseUrl: string): void {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new Error("The robot's base address is not a valid address.");
  }
  if (
    !(u.protocol === "http:" || u.protocol === "https:") ||
    !LOCAL_HOSTS.has(u.hostname)
  )
    throw new Error(
      "The robot may only use a localhost address until the owner approves OCTA's real address.",
    );
}

/** Screenshots in memory (tests and the local dev server): reference = content hash. */
export function memoryEvidence() {
  const shots = new Map<
    string,
    { bytes: Uint8Array; ref: string; step: string; at: string }
  >();
  const store: EvidenceStore = async (s) => {
    const id = `rpa-shot:${createHash("sha256").update(s.bytes).digest("hex").slice(0, 16)}`;
    shots.set(id, s);
    return id;
  };
  return { store, shots };
}

const isPlaywrightTimeout = (e: unknown) =>
  e instanceof Error && e.name === "TimeoutError";

/** The first word of a list item: OCTA shows each change's reference first. */
const refOf = (item: string) => item.split(/\s+/)[0] ?? "";

const OPEN: Record<
  OctaWrite["type"],
  "reassign" | "follow_up" | "note" | "call_task"
> = {
  reassign_lead: "reassign",
  set_follow_up: "follow_up",
  add_note: "note",
  create_call_task: "call_task",
};

/** One sign-in session for one change or read. */
class Run {
  private page: ScreenPage | null = null;
  private readonly deadline: number;
  constructor(
    private readonly d: RobotDeps,
    private readonly stepMs: number,
    totalMs: number,
    private readonly ref: string,
    private readonly crmLeadId: string,
  ) {
    this.deadline = Date.now() + totalMs;
  }

  private get p(): ScreenPage {
    if (!this.page) throw new OctaError("failed", "The robot has no page.");
    return this.page;
  }

  /** Runs one action with its timeout; anything else that goes wrong is a plain failure (no page text). */
  async step<T>(name: string, fn: (ms: number) => Promise<T>): Promise<T> {
    const left = this.deadline - Date.now();
    if (left <= 0)
      throw new OctaError(
        "timeout",
        `The robot ran out of time before: ${name}.`,
      );
    const ms = Math.min(this.stepMs, left);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fn(ms),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new OctaError(
                  "timeout",
                  `The robot timed out after ${ms} ms at: ${name}.`,
                ),
              ),
            ms,
          );
        }),
      ]);
    } catch (e) {
      if (e instanceof OctaError) throw e;
      if (isPlaywrightTimeout(e))
        throw new OctaError("timeout", `The robot timed out at: ${name}.`);
      throw new OctaError("failed", `The robot could not: ${name}.`);
    } finally {
      clearTimeout(timer);
    }
  }

  async open() {
    this.page = await this.step("open a browser page", () => this.d.openPage());
  }

  async close() {
    try {
      await this.page?.close();
    } catch {
      /* a page that will not close is left to the browser */
    }
  }

  /** Keeps a screenshot as evidence and writes its reference to the locked record. */
  async shoot(step: string, outcome: string, extra: Record<string, string>) {
    const at = (this.d.now ?? (() => new Date()))().toISOString();
    let evidence: string;
    try {
      const bytes = await this.step("take a screenshot", () =>
        this.p.screenshot(),
      );
      evidence = await this.d.evidence({ bytes, ref: this.ref, step, at });
    } catch {
      evidence = "unavailable";
    }
    try {
      await this.d.locked({
        at,
        kind: "write",
        actor: ROBOT_ACTOR,
        ref: `crm_change#${this.ref}`,
        detail: {
          route: "robot",
          crmLeadId: this.crmLeadId,
          step,
          outcome,
          evidence,
          ...extra,
        },
      });
    } catch {
      this.d.log?.({ step: "robot_locked_failed", ref: this.ref });
    }
    return evidence;
  }

  /** Stops with a screenshot unless the page is the expected screen (US-4.16). */
  async expect(screen: RobotScreen) {
    const check = await screenCheck(
      (k) => settingValue({ settings: this.d.settings }, k),
      screen,
    );
    const m = await this.step(`check the ${screen} screen`, () =>
      matchScreen(this.p, this.d.baseUrl, screen, check),
    );
    if (m.ok) return;
    const evidence = await this.shoot(screen, "unfamiliar_screen", {
      reason: m.reason,
    });
    this.d.log?.({
      step: "robot_unfamiliar_screen",
      ref: this.ref,
      screen,
      evidence,
    });
    throw new OctaError(
      "failed",
      `The robot stopped at an unfamiliar screen (expected ${screen}: ${m.reason}). Screenshot ${evidence}.`,
    );
  }

  /** Sign in and open the lead; false when OCTA has no such lead. */
  async openLead(login: { user: string; password: string }): Promise<boolean> {
    const base = this.d.baseUrl.replace(/\/$/, "");
    await this.step("open the sign-in screen", (ms) =>
      this.p.goto(`${base}${SIGN_IN_PATH}`, ms),
    );
    await this.expect("sign_in");
    await this.step("type the user name", (ms) =>
      this.p.fill(UI.signIn.user, login.user, ms),
    );
    await this.step("type the password", (ms) =>
      this.p.fill(UI.signIn.password, login.password, ms),
    );
    await this.step("sign in", (ms) => this.p.press(UI.signIn.button, ms));
    await this.expect("lead_search");
    await this.step("type the lead id", (ms) =>
      this.p.fill(UI.search.leadId, this.crmLeadId, ms),
    );
    await this.step("search", (ms) => this.p.press(UI.search.button, ms));
    const path = pathWithin(this.d.baseUrl, this.p.url());
    if (path !== null && SCREENS.lead_search.path.test(path)) {
      const notice = await this.step("read the search result", () =>
        this.p.notice(),
      );
      if (notice?.toLowerCase().includes(UI.search.notFound.toLowerCase())) {
        await this.expect("lead_search");
        return false;
      }
    }
    await this.expect("lead_detail");
    const shown = await this.step("read the lead id", () =>
      this.p.field(UI.detail.leadId),
    );
    if (shown !== this.crmLeadId)
      throw new OctaError(
        "failed",
        "The robot opened a different lead than the one asked for; nothing was changed.",
      );
    return true;
  }

  /** The lead as the detail screen shows it, plus every change reference in its activity. */
  async record(): Promise<{ record: OctaLeadRecord; refs: Set<string> }> {
    return this.step("read the lead", async () => {
      const [slm, followUp, activity, notes, tasks] = await Promise.all([
        this.p.field(UI.detail.slm),
        this.p.field(UI.detail.followUp),
        this.p.list(UI.detail.activity),
        this.p.list(UI.detail.notes),
        this.p.list(UI.detail.tasks),
      ]);
      const noteRefs = notes.map(refOf).filter(Boolean);
      const taskRefs = tasks.map(refOf).filter(Boolean);
      return {
        record: {
          crmLeadId: this.crmLeadId,
          slm: slm ?? "",
          followUpOn:
            followUp && /^\d{4}-\d{2}-\d{2}$/.test(followUp) ? followUp : null,
          noteRefs,
          taskRefs,
        },
        refs: new Set([
          ...activity.map(refOf).filter(Boolean),
          ...noteRefs,
          ...taskRefs,
        ]),
      };
    });
  }

  /** Opens the change's form, fills it with the ref, saves and lands back on the lead. */
  async change(w: OctaWrite) {
    const screen = OPEN[w.type];
    const ui = UI[screen];
    await this.step(`open the ${screen} form`, (ms) =>
      this.p.press(ui.open, ms),
    );
    await this.expect(screen);
    const fields: [string, string][] =
      w.type === "reassign_lead"
        ? [[UI.reassign.slm, w.toSlm]]
        : w.type === "set_follow_up"
          ? [[UI.follow_up.date, w.followUpOn]]
          : w.type === "add_note"
            ? [
                [UI.note.note, w.note],
                [UI.note.outcome, w.outcome ?? ""],
              ]
            : [
                [UI.call_task.slm, w.slm],
                [UI.call_task.due, w.due],
              ];
    for (const [label, value] of [...fields, [UI.reference, w.ref]] as const)
      await this.step(`type into ${label}`, (ms) =>
        this.p.fill(label, value, ms),
      );
    await this.step("save", (ms) => this.p.press(UI.save, ms));
    await this.expect("lead_detail");
  }
}

/** Builds the robot. Production does not call this yet (crm/runtime.ts keeps `robot: null`). */
export function createOctaRobot(d: RobotDeps): OctaCrm {
  assertLocalOnly(d.baseUrl);
  const read = (key: string) => settingValue({ settings: d.settings }, key);

  async function start(ref: string, crmLeadId: string, timeoutMs: number) {
    if ((await read(ROBOT_KEYS.enabled)) !== "on")
      throw new OctaError("not_configured", "The OCTA robot is switched off.");
    const login = await d.login(String(await read(ROBOT_KEYS.loginName)));
    if (!login)
      throw new OctaError(
        "not_configured",
        "The OCTA robot has no service login.",
      );
    const stepMs = Number(await read(ROBOT_KEYS.actionTimeoutSeconds)) * 1000;
    const run = new Run(d, stepMs, timeoutMs, ref, crmLeadId);
    await run.open();
    return { run, login };
  }

  return {
    route: "robot",

    async write(w, { timeoutMs }) {
      const { run, login } = await start(w.ref, w.crmLeadId, timeoutMs);
      try {
        if (!(await run.openLead(login)))
          throw new OctaError("not_found", "No such lead in OCTA.");
        const before = await run.record();
        if (before.refs.has(w.ref)) {
          // OCTA already shows this change: a repeat is a no-op.
          await run.shoot("lead_detail", "already_made", { type: w.type });
          d.log?.({ step: "robot_already_made", ref: w.ref });
          return;
        }
        await run.change(w);
        const after = await run.record();
        const ok = shows(w, after.record);
        await run.shoot("lead_detail", ok ? "made" : "not_shown", {
          type: w.type,
        });
        if (!ok)
          throw new OctaError(
            "failed",
            "The robot saved the change but the lead does not show it.",
          );
      } finally {
        await run.close();
      }
    },

    async read(crmLeadId) {
      // A read has the same overall limit as a write (the adapter's crm.api_timeout_seconds).
      const timeoutMs = Number(await read(CRM_KEYS.apiTimeoutSeconds)) * 1000;
      const { run, login } = await start(
        `read#${crmLeadId}`,
        crmLeadId,
        timeoutMs,
      );
      try {
        if (!(await run.openLead(login))) return null;
        return (await run.record()).record;
      } finally {
        await run.close();
      }
    },
  };
}
