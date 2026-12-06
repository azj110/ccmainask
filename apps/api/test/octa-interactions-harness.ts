import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

export const appSource = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);
export const rulesSource = readFileSync(
  new URL("../../web/public/octa/octa-rules.js", import.meta.url),
  "utf8",
);
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
    "utf8",
  ),
);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Payload = any;

export function rulesEngine() {
  const context = createContext({});
  runInContext(rulesSource, context);
  return context.OCTARules;
}

/** Text-only DOM over synthetic fixture data; proves markup and calls, not layout. */
export function bootApp(
  mutate: (payload: Payload) => void = () => {},
  octa: Record<string, unknown> = {},
) {
  const makeNode = (id: string) => {
    const self: Record<string, unknown> = {
      id,
      value: "",
      disabled: false,
      isConnected: true,
      innerHTML: "",
      textContent: "",
      style: {},
      dataset: {},
      options: [],
      children: [],
      classList: {
        contains: () => false,
        add() {},
        remove() {},
        toggle() {},
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      appendChild() {},
      prepend() {},
      remove() {},
      replaceChildren() {},
      getContext: () => ({}),
      parentElement: { querySelectorAll: () => [] },
    };
    return self;
  };
  const nodes = new Map<string, ReturnType<typeof makeNode>>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id)!;
  };
  const charts: Record<string, unknown>[] = [];
  const payload = structuredClone(fixture);
  mutate(payload);
  const context = createContext({
    document: {
      addEventListener() {},
      dispatchEvent() {},
      querySelector: (selector: string) => node(selector),
      querySelectorAll: () => [],
      createElement: () => makeNode("created"),
      getElementById: node,
      body: makeNode("body"),
    },
    console,
    CustomEvent: class {},
    OCTA_PAYLOAD: payload,
    // These tests check the services too; the first client release hides them (octa-app.js).
    OCTA_FORCE_SERVICES: true,
    Chart: class {
      static defaults = { font: {} };
      constructor(_ctx: unknown, cfg: Record<string, unknown>) {
        charts.push(cfg);
      }
      destroy() {}
    },
  });
  context.window = context;
  context.scrollTo = () => {};
  context.OCTA = octa;
  runInContext(rulesSource, context);
  runInContext(appSource, context);
  const run = (code: string) => runInContext(code, context);
  run("refreshForFilters=async()=>{};");
  return { node, run, context, charts, payload };
}

export const approvedTarget = (value: number) => ({
  value,
  state: "configured",
  approval: "approved",
  version: 3,
  scope: "group",
  unit: "fraction",
});

/** Marks synthetic thresholds as Admin-approved for the fixture's only unit. */
export function approve(payload: Payload, targets: Record<string, number>) {
  const unitId = payload.scope.units[0].unitId;
  payload.config.targetApproved = true;
  payload.config.effective = {
    [unitId]: {
      "command-center": {
        targets: Object.fromEntries(
          Object.entries(targets).map(([k, v]) => [k, approvedTarget(v)]),
        ),
      },
    },
  };
}
