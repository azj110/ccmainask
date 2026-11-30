#!/usr/bin/env node
// PreToolUse guard for Bash commands in this repo. Exit 2 = block; the message goes back to Claude.
// Node (not python/bash) so it works the same on Windows (Git Bash), macOS and Linux.
import { execSync } from "node:child_process";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let cmd;
  try {
    cmd = JSON.parse(raw)?.tool_input?.command ?? "";
  } catch {
    cmd = raw;
  }
  const block = (why) => {
    process.stderr.write(
      `BLOCKED by factory guard: ${why}. Explain to the owner in plain English instead.\n`,
    );
    process.exit(2);
  };
  const t = cmd.toLowerCase();
  const rules = [
    [/git\s+push.*(--force|\s-f(\s|$))/, "force push"],
    [
      /git\s+push/,
      "pushing to a remote needs the owner's explicit OK — ask him to run it",
    ],
    [/git\s+(reset\s+--hard|clean\s+-[a-z]*f)/, "discarding work"],
    [/rm\s+-[a-z]*r[a-z]*\s+(\/|~|\$home|\.\.)(\s|$)/, "dangerous delete"],
    [
      /(drop\s+(table|database|schema)|truncate\s+table|delete\s+from\s)/,
      "destructive database command",
    ],
    [
      /(cdk\s+(deploy|destroy|bootstrap)|npm\s+run\s+(deploy|synth:infra:prod\s+.*--deploy))/,
      "AWS/CDK deploy",
    ],
    [
      /\baws\s+(?!--version)/,
      "AWS CLI call — production systems are off-limits",
    ],
    [
      /(redshift-data|execute-statement|psql\s|mysql\s)/,
      "live database access",
    ],
    [
      /(vercel.*--prod|netlify\s+deploy|fly\s+deploy|kubectl|terraform\s+apply)/,
      "deploy / production infrastructure",
    ],
    [
      /(cat|less|head|tail|more|type|get-content|echo|printenv|env)\b.*(\.env\b|id_rsa|\.pem\b|credentials|secret)/,
      "reading secrets",
    ],
    [/^\s*(printenv|env|set)\s*$/, "printing environment secrets"],
  ];
  for (const [re, why] of rules) if (re.test(t)) block(why);
  if (/git\s+(add|commit)/.test(t)) {
    if (
      /git\s+add.*(\.env|\.pem|\.key|credentials)/.test(t) &&
      !/\.example/.test(t)
    )
      block("staging a secrets file");
    try {
      const staged = execSync("git diff --cached --name-only", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const bad = staged
        .split("\n")
        .filter(
          (f) =>
            /(^|\/)\.env($|\.)|\.pem$|\.key$|id_rsa|credentials/i.test(f) &&
            !/\.example$/.test(f),
        );
      if (bad.length)
        block(
          `secret files are staged: ${bad.join(", ")} — unstage them (git restore --staged)`,
        );
    } catch {
      // not a git repo or git missing: nothing staged to check
    }
  }
  process.exit(0);
});
