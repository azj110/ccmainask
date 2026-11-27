import {
  ANALYSIS_CATALOG,
  SUGGESTED_RULES,
  SqlRejected,
  runAnalysisSql,
  type AnalysisConfig,
} from "./analysis.js";
import { COMMAND_CENTER_RULES } from "./ask.js";
import type { AskStore } from "./ask-route.js";
import { ToolInputError } from "./tools.js";

/**
 * Analyst mode and rules for the Claude connector: the same permission, rules and warehouse as
 * the Ask panel inside Command Center, so a Pro/Team Claude account gets both modes.
 */
export const RULES_TOOL = {
  name: "get_rules",
  description:
    "Show the rules behind the answers. mode 'command-center' = the dashboard's rules (read-only). mode 'analyst' = this analyst's own rules (null if none set yet, with suggested starting rules).",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["command-center", "analyst"] },
    },
    required: ["mode"],
    additionalProperties: false,
  },
};

export const ANALYST_TOOLS = [
  {
    name: "query_data",
    description: `Analyst mode: one read-only SQL query on the warehouse, following ONLY the analyst's own rules. Before the first query in a conversation call get_rules(mode analyst); if they have none, ask them for rules (offer the suggested ones) and save_rules before querying. No row cap; very large results return the first rows plus the total count.\n${ANALYSIS_CATALOG}`,
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string" } },
      required: ["sql"],
      additionalProperties: false,
    },
  },
  {
    name: "save_rules",
    description:
      "Analyst mode: save the analyst's full rule set (replaces the old one). Use when they set or change a rule, then show them the saved rules.",
    inputSchema: {
      type: "object",
      properties: { rules: { type: "string", maxLength: 8000 } },
      required: ["rules"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_rules",
    description:
      "Analyst mode: delete all of the analyst's rules. Only when they ask to.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

export const ANALYST_TOOL_NAMES = new Set([
  RULES_TOOL.name,
  ...ANALYST_TOOLS.map((t) => t.name),
]);

export async function callAnalystTool(
  name: string,
  rawArgs: unknown,
  who: {
    userId: string;
    analyst: boolean;
    store: AskStore;
    analysis: AnalysisConfig | null;
  },
): Promise<unknown> {
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  if (name === "get_rules" && args.mode !== "analyst")
    return {
      mode: "command-center",
      editable: false,
      rules: COMMAND_CENTER_RULES,
    };
  if (!who.analyst)
    throw new ToolInputError(
      "Analyst mode isn't switched on for your account. An admin can turn it on under Ask → Analyst access.",
    );
  switch (name) {
    case "get_rules": {
      const rules = await who.store.getRules(who.userId);
      return {
        mode: "analyst",
        editable: true,
        rules,
        ...(rules ? {} : { suggested: SUGGESTED_RULES }),
      };
    }
    case "save_rules": {
      const rules = String(args.rules ?? "").trim();
      if (!rules || rules.length > 8000)
        throw new ToolInputError(
          "Rules must be 1–8,000 characters. To remove them, use delete_rules.",
        );
      await who.store.saveRules(who.userId, rules);
      return { saved: true, rules };
    }
    case "delete_rules":
      await who.store.deleteRules(who.userId);
      return { deleted: true };
    case "query_data": {
      const rules = await who.store.getRules(who.userId);
      if (!rules)
        throw new ToolInputError(
          `No analyst rules set. Ask the analyst for their rules first (offer these suggested rules), then save_rules:\n${SUGGESTED_RULES}`,
        );
      if (!who.analysis)
        throw new ToolInputError("The data warehouse is not connected yet.");
      try {
        return await runAnalysisSql(who.analysis, args.sql);
      } catch (e) {
        if (e instanceof SqlRejected) throw new ToolInputError(e.message);
        throw e;
      }
    }
    default:
      throw new ToolInputError(`Unknown tool ${name}`);
  }
}
