import { DATA_TOOLS } from "../talk/connector-data.js";
import { TOPICS } from "../talk/rulebook.js";
import type { DemoConfig } from "./config.js";
import { DEMO_SERVER_NAME } from "./config.js";
import { realTermsFromCode } from "./install.js";
import { demoToolDefs, demoTopics } from "./text.js";

/**
 * What the connector shows in demo mode (talk/index.ts reads this when options.demo is set):
 * - a neutral name and instructions, and a sign-in page with no client name;
 * - the rulebook through the alias pass, with unit quirks removed;
 * - the data tools only (descriptions through the same pass). The dashboard's own tools read the
 *   live engine, define and get_rules print the live rules, and data_status reads the live feed
 *   gate, so all of them are off. Action MCP write tools are always off; the read-only Action
 *   tools only when the owner switches journeys and actions on (open decision; default off).
 */
export type DemoTalk = {
  name: string;
  serverName: string;
  instructions: string;
  topics: Record<string, string>;
  tools: readonly (typeof DATA_TOOLS)[number][];
  /** Tool names a demo call may use; anything else is refused. */
  allowed: ReadonlySet<string>;
  showActions: boolean;
  loginPage: (
    action: string,
    request: string,
    clientName: string,
    error?: string,
  ) => string;
};

export const DEMO_REFUSED = "Not available in the demo.";
/** Data tools that read tables the demo leaves out (prescriptions, procedures, clinical text). */
export const DEMO_HIDDEN: ReadonlySet<string> = new Set(["lead_detail"]);

export function demoInstructions(cfg: DemoConfig): string {
  return (
    `${cfg.connectorName} for ${cfg.groupName} (demo): OPD to admission, advice and leads, on anonymised and altered data. ` +
    "At the start of a chat call get_context(start) once; load other topics only when a question needs them. " +
    "Call recall before working a question out from scratch. Prefer kpi_summary, op_to_ip, volume_trend, pipeline, doctor_impact, specialty_compare and slm_performance; use query_data (the cc_demo tables) for anything else and aggregate in SQL. If a tool says 'still running', call get_result with its ticket. " +
    "State only numbers the tools return; say unit, dates and base. Names are invented and figures altered: never present a figure as a real hospital's result. " +
    "When the user gives a rule, decision or finding worth keeping, remember it: scope me for them, scope team proposes it for an admin to approve. " +
    "Patient name, phone, age and address are never available."
  );
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

function loginPage(cfg: DemoConfig) {
  return (
    action: string,
    request: string,
    clientName: string,
    error?: string,
  ) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to ${esc(cfg.connectorName)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f6f8;color:#1c2330;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);width:min(360px,calc(100vw - 32px))}
h1{font-size:18px;margin:0 0 6px}p{font-size:13px;color:#5b6475;margin:0 0 18px;line-height:1.45}
label{display:block;font-size:13px;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c9ced8;border-radius:8px;font-size:14px}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#1f4fd1;color:#fff;font-size:14px;cursor:pointer}
.err{color:#b42318;font-size:13px;margin-top:10px}</style></head><body><main>
<h1>Connect ${esc(clientName)} to ${esc(cfg.connectorName)}</h1>
<p>Sign in with your demo account. The assistant reads ${esc(cfg.groupName)}'s demo data: anonymised and altered, with invented names.</p>
<form method="post" action="${esc(action)}">
<input type="hidden" name="request" value="${esc(request)}">
<label for="u">User ID</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<button type="submit">Sign in and connect</button></form></main></body></html>`;
}

export function demoTalk(
  cfg: DemoConfig,
  terms: readonly string[] = realTermsFromCode(),
): DemoTalk {
  const tools = demoToolDefs(
    DATA_TOOLS.filter((t) => !DEMO_HIDDEN.has(t.name)),
    cfg,
    terms,
  );
  return {
    name: cfg.connectorName,
    serverName: DEMO_SERVER_NAME,
    instructions: demoInstructions(cfg),
    topics: demoTopics(TOPICS, cfg, terms),
    tools,
    allowed: new Set(tools.map((t) => t.name)),
    showActions: cfg.showActions,
    loginPage: loginPage(cfg),
  };
}
