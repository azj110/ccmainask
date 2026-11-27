import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type Message,
  type Tool,
} from "@aws-sdk/client-bedrock-runtime";
import {
  ANALYSIS_CATALOG,
  SqlRejected,
  analysisConfig,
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
 * The Ask panel inside Command Center. Claude runs on Amazon Bedrock in CARE's own AWS account
 * (no API key, no outside account). Command Center mode answers from the dashboard routes as the
 * signed-in user; analysis mode from the ttd_rules views. Neither sees a patient key or row.
 */
export type AskMode = "command-center" | "analysis";
export type AskTurn = { role: "user" | "assistant"; text: string };
export type AskResult = {
  answer: string;
  mode: AskMode;
  rules: string;
  steps: { tool: string; detail: string }[];
};
export type Converse = (input: {
  system: string;
  messages: Message[];
  tools: Tool[];
}) => Promise<{ content: ContentBlock[]; stop: string | undefined }>;

const MAX_ROUNDS = 6;

export function bedrockConverse(
  env: NodeJS.ProcessEnv = process.env,
): Converse | null {
  const modelId = env.ASK_MODEL_ID;
  if (!modelId) return null;
  const client = new BedrockRuntimeClient({
    region: env.ASK_REGION ?? env.AWS_REGION ?? "ap-south-1",
  });
  return async ({ system, messages, tools }) => {
    const out = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: system }],
        messages,
        toolConfig: { tools },
        inferenceConfig: { maxTokens: 1500, temperature: 0 },
      }),
    );
    return {
      content: out.output?.message?.content ?? [],
      stop: out.stopReason,
    };
  };
}

const spec = (
  name: string,
  description: string,
  schema: Record<string, unknown>,
): Tool => ({
  toolSpec: { name, description, inputSchema: { json: schema as never } },
});

const analysisTools: Tool[] = [
  spec(
    "query_analysis",
    "Run one read-only aggregate SQL query on the ttd_rules views. Returns at most 200 rows; counts under 5 show as <5.",
    {
      type: "object",
      properties: { sql: { type: "string" } },
      required: ["sql"],
      additionalProperties: false,
    },
  ),
  spec(
    "define",
    `What a Command Center term means. Terms: ${DEFINITION_KEYS.join(", ")}.`,
    {
      type: "object",
      properties: { term: { type: "string", enum: DEFINITION_KEYS } },
      required: ["term"],
      additionalProperties: false,
    },
  ),
];

const ccTools: Tool[] = TOOLS.map((t) =>
  spec(t.name, t.description, t.inputSchema as Record<string, unknown>),
);

function systemPrompt(mode: AskMode, today: string): string {
  const common = `Today is ${today} (IST). Answer in short plain English for a hospital leader: the number first, then one line on what it means. Name the unit, the dates and the rules used. State only numbers the tools returned. Patient-level data is never available; if asked, say so.`;
  return mode === "command-center"
    ? `${INSTRUCTIONS}\n${common}\nThese are Command Center rules (Power BI parity).`
    : `You answer from CARE Hospitals' analysis views with the November 2026 analysis rules (HIS-checked 90-day conversion).\n${ANALYSIS_CATALOG}\n${common}\nSay "analysis rules" in the answer, since Command Center may show a different number.`;
}

export async function ask(input: {
  question: string;
  mode: AskMode;
  history: AskTurn[];
  read: Read;
  converse: Converse;
  analysis: AnalysisConfig | null;
  today: string;
}): Promise<AskResult> {
  const steps: AskResult["steps"] = [];
  const messages: Message[] = [
    ...input.history
      .slice(-6)
      .map((t): Message => ({ role: t.role, content: [{ text: t.text }] })),
    { role: "user", content: [{ text: input.question }] },
  ];
  const tools = input.mode === "analysis" ? analysisTools : ccTools;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const reply = await input.converse({
      system: systemPrompt(input.mode, input.today),
      messages,
      tools,
    });
    messages.push({ role: "assistant", content: reply.content });
    const uses = reply.content.filter((c) => c.toolUse);
    if (reply.stop !== "tool_use" || !uses.length) {
      const answer = reply.content
        .map((c) => c.text ?? "")
        .join("")
        .trim();
      return {
        answer: answer || "No answer.",
        mode: input.mode,
        rules:
          input.mode === "analysis"
            ? "Analysis rules: HIS-checked 90-day conversion"
            : "Command Center rules",
        steps,
      };
    }
    const results: ContentBlock[] = [];
    for (const block of uses) {
      const use = block.toolUse!;
      const args = (use.input ?? {}) as Record<string, unknown>;
      let text: string;
      let status: "success" | "error" = "success";
      try {
        if (input.mode === "analysis" && use.name === "query_analysis") {
          if (!input.analysis)
            throw new ToolInputError("Analysis data is not connected yet.");
          steps.push({
            tool: "query_analysis",
            detail: String(args.sql ?? ""),
          });
          text = JSON.stringify(await runAnalysisSql(input.analysis, args.sql));
        } else if (use.name === "define") {
          steps.push({ tool: "define", detail: String(args.term ?? "") });
          const d = DEFINITIONS[String(args.term ?? "")];
          if (!d) throw new ToolInputError("Unknown term.");
          text = d;
        } else if (input.mode === "command-center") {
          steps.push({ tool: use.name!, detail: JSON.stringify(args) });
          text = JSON.stringify(await callTool(use.name!, args, input.read));
        } else throw new ToolInputError("Tool not available in this mode.");
      } catch (e) {
        if (e instanceof SessionExpired) throw e;
        status = "error";
        text =
          e instanceof ToolInputError || e instanceof SqlRejected
            ? e.message
            : "The data could not be read right now.";
      }
      results.push({
        toolResult: {
          toolUseId: use.toolUseId,
          content: [{ text }],
          status,
        },
      });
    }
    messages.push({ role: "user", content: results });
  }
  return {
    answer:
      "That took too many steps. Try a narrower question (one unit, one period).",
    mode: input.mode,
    rules: "",
    steps,
  };
}

export { analysisConfig };
