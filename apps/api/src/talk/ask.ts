import {
  ANALYSIS_CATALOG,
  SUGGESTED_RULES,
  SqlRejected,
  runAnalysisSql,
  type AnalysisConfig,
} from "./analysis.js";
import { DEFINITIONS, DEFINITION_KEYS } from "./definitions.js";
import {
  INSTRUCTIONS,
  SessionExpired,
  TOOLS,
  ToolInputError,
  callTool,
  type Read,
} from "./tools.js";

/**
 * The Ask panel inside Command Center. Two modes:
 *  - command-center: answers from the dashboard's own routes, Command Center rules.
 *  - analyst: SQL over ttd_raw / ttd_rules, following the analyst's OWN rules. With no rules
 *    saved, Ask asks for them first (suggesting a starting set) and answers nothing else.
 * The model connection is pluggable (see Converse); which Claude account pays is decided apart.
 */
export type AskMode = "command-center" | "analyst";
export type AskTurn = { role: "user" | "assistant"; text: string };
export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    };
export type Msg = { role: "user" | "assistant"; content: string | Block[] };
export type ToolDef = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};
export type Converse = (input: {
  system: string;
  messages: Msg[];
  tools: ToolDef[];
}) => Promise<{ content: Block[]; stop: string | undefined }>;

export type AskResult = {
  answer: string;
  mode: AskMode;
  rules: string;
  steps: { tool: string; detail: string }[];
  needsRules?: { suggested: string };
  rulesChanged?: boolean;
};

export type RuleStore = {
  get: () => Promise<string | null>;
  save: (rules: string) => Promise<void>;
  remove: () => Promise<void>;
};

const MAX_ROUNDS = 8;

/** Anthropic Messages API over fetch; the key comes from the server, never the browser. */
export function anthropicConverse(
  getKey: () => Promise<string | null>,
  model: string,
  fetchFn: typeof fetch = fetch,
): Converse {
  return async ({ system, messages, tools }) => {
    const key = await getKey();
    if (!key) throw new ToolInputError("Ask is not connected to Claude yet.");
    const response = await fetchFn("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2000,
        system,
        messages,
        tools,
      }),
    });
    if (!response.ok) throw new Error(`Claude returned ${response.status}`);
    const body = (await response.json()) as {
      content?: Block[];
      stop_reason?: string;
    };
    return { content: body.content ?? [], stop: body.stop_reason };
  };
}

const analystTools: ToolDef[] = [
  {
    name: "query_data",
    description:
      "Run one read-only SQL query on ttd_raw tables or ttd_rules views. No row cap; very large results come back as the first rows plus the total count.",
    input_schema: {
      type: "object",
      properties: { sql: { type: "string" } },
      required: ["sql"],
      additionalProperties: false,
    },
  },
  {
    name: "save_rules",
    description:
      "Save the analyst's full rule set (replaces the old one). Use when they set or change a rule; show them the new rules.",
    input_schema: {
      type: "object",
      properties: { rules: { type: "string", maxLength: 8000 } },
      required: ["rules"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_rules",
    description:
      "Delete all of the analyst's rules. Only when they ask to delete them.",
    input_schema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const ccTools: ToolDef[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.inputSchema as Record<string, unknown>,
}));

/** Command Center's own rules, shown on the Rules button and given to the model. */
export const COMMAND_CENTER_RULES = DEFINITION_KEYS.map(
  (k) => `- ${DEFINITIONS[k]}`,
).join("\n");

function systemPrompt(mode: AskMode, rules: string, today: string): string {
  const common = `Today is ${today} (IST). Answer in short plain English for a hospital leader: the number first, then one line on what it means. Name the unit and the dates. State only numbers the tools returned.`;
  return mode === "command-center"
    ? `${INSTRUCTIONS}\n${common}\nCommand Center rules:\n${COMMAND_CENTER_RULES}`
    : `You are the analyst assistant for CARE Hospitals' OCTA and HIS data.\n${ANALYSIS_CATALOG}\n${common}\nFollow ONLY the analyst's rules below. If a question needs a rule they have not set, ask them for it before querying. If they change or delete a rule, call save_rules (or delete_rules) first.\nAnalyst's rules:\n${rules}`;
}

export async function ask(input: {
  question: string;
  mode: AskMode;
  history: AskTurn[];
  read: Read;
  converse: Converse;
  analysis: AnalysisConfig | null;
  rules: RuleStore;
  today: string;
}): Promise<AskResult> {
  const steps: AskResult["steps"] = [];
  let rules =
    input.mode === "analyst" ? await input.rules.get() : COMMAND_CENTER_RULES;
  let rulesChanged = false;
  if (input.mode === "analyst" && !rules)
    return {
      answer:
        "Before I answer, set your rules: how conversion is counted, which window, what to leave out. Start from the suggested rules below, edit them, or write your own.",
      mode: "analyst",
      rules: "",
      steps,
      needsRules: { suggested: SUGGESTED_RULES },
    };
  const messages: Msg[] = [
    ...input.history
      .slice(-6)
      .map((t): Msg => ({ role: t.role, content: t.text })),
    { role: "user", content: input.question },
  ];
  const tools = input.mode === "analyst" ? analystTools : ccTools;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const reply = await input.converse({
      system: systemPrompt(input.mode, rules ?? "", input.today),
      messages,
      tools,
    });
    messages.push({ role: "assistant", content: reply.content });
    const uses = reply.content.filter(
      (c): c is Extract<Block, { type: "tool_use" }> => c.type === "tool_use",
    );
    if (reply.stop !== "tool_use" || !uses.length) {
      const answer = reply.content
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("")
        .trim();
      return {
        answer: answer || "No answer.",
        mode: input.mode,
        rules:
          input.mode === "analyst"
            ? "Your analyst rules"
            : "Command Center rules",
        steps,
        ...(rulesChanged ? { rulesChanged } : {}),
      };
    }
    const results: Block[] = [];
    for (const use of uses) {
      const args = (use.input ?? {}) as Record<string, unknown>;
      let text: string;
      let isError = false;
      try {
        if (input.mode === "analyst" && use.name === "query_data") {
          if (!input.analysis)
            throw new ToolInputError(
              "The data warehouse is not connected yet.",
            );
          steps.push({ tool: "query_data", detail: String(args.sql ?? "") });
          text = JSON.stringify(await runAnalysisSql(input.analysis, args.sql));
        } else if (input.mode === "analyst" && use.name === "save_rules") {
          const next = String(args.rules ?? "")
            .trim()
            .slice(0, 8000);
          if (!next)
            throw new ToolInputError("Rules can't be empty; use delete_rules.");
          await input.rules.save(next);
          rules = next;
          rulesChanged = true;
          steps.push({ tool: "save_rules", detail: "" });
          text = "Saved.";
        } else if (input.mode === "analyst" && use.name === "delete_rules") {
          await input.rules.remove();
          rules =
            "(none: the analyst deleted all rules; ask for new rules before any query)";
          rulesChanged = true;
          steps.push({ tool: "delete_rules", detail: "" });
          text = "Deleted.";
        } else if (input.mode === "command-center") {
          steps.push({ tool: use.name, detail: JSON.stringify(args) });
          text = JSON.stringify(await callTool(use.name, args, input.read));
        } else throw new ToolInputError("Tool not available in this mode.");
      } catch (e) {
        if (e instanceof SessionExpired) throw e;
        isError = true;
        text =
          e instanceof ToolInputError || e instanceof SqlRejected
            ? e.message
            : "The data could not be read right now.";
      }
      results.push({
        type: "tool_result",
        tool_use_id: use.id,
        content: text,
        ...(isError ? { is_error: true } : {}),
      });
    }
    messages.push({ role: "user", content: results });
  }
  return {
    answer: "That took too many steps. Try a narrower question.",
    mode: input.mode,
    rules: "",
    steps,
    ...(rulesChanged ? { rulesChanged } : {}),
  };
}
