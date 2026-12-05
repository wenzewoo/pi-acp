/**
 * Adapter-level slash commands executed without a model turn.
 */

import { statSync } from "node:fs";
import { errorMessage } from "../log.ts";
import { piInstallation } from "../pi/api.ts";
import { SKILL_COMMAND_PREFIX, SUBAGENT_COMMAND_PREFIX } from "./commands.ts";
import { modelValue, thinkingLabel } from "./config-options.ts";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { PiAcpSession } from "./session.ts";
import { VERSION } from "../version.ts";

export interface CommandOutcome {
  /** Reply text; absent when `prompt` starts a turn instead. */
  text?: string;
  /** Expanded prompt to run as this turn instead of answering with `text`. */
  prompt?: string;
  /** Config options changed; the agent republishes them. */
  refresh?: { config?: boolean };
}

/** Two-column markdown table without a header row (the `/status` look). */
function table(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return [
    "| | |",
    "|---|---|",
    ...rows.map(([key, value]) => `| ${cell(key)} | ${cell(value)} |`),
  ].join("\n");
}

function cell(value: unknown): string {
  return String(value).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function code(value: string): string {
  return `\`${value.replace(/`/g, "\\`")}\``;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"] as const;
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit] ?? "KB"}`;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function fileSize(path: string): string {
  try {
    return formatBytes(statSync(path).size);
  } catch {
    return "unknown";
  }
}

function reduction(before: number, after: number): string {
  if (before <= 0 || after >= before) return "0%";
  return `${Math.round((1 - after / before) * 100)}%`;
}

const MAX_SKILL_DESCRIPTION = 100;

function skillList(skills: readonly Skill[]): string {
  return [
    table(
      skills.map((skill) => [
        code(`${SKILL_COMMAND_PREFIX}${skill.name}`),
        skill.description.length > MAX_SKILL_DESCRIPTION
          ? `${skill.description.slice(0, MAX_SKILL_DESCRIPTION - 1)}…`
          : skill.description,
      ]),
    ),
    "",
    "Run one with `/skills:<name> [instructions]`.",
  ].join("\n");
}

/** `/skills:<name> [instructions]` expands to the prompt pi runs for a skill. */
function skillCommandOutcome(
  pi: PiAcpSession["session"],
  name: string,
  args: string,
): CommandOutcome {
  const skills = pi.resourceLoader.getSkills().skills;
  const requested = name.slice(SKILL_COMMAND_PREFIX.length);
  const skill = skills.find((candidate) => candidate.name === requested);
  if (skill === undefined)
    return { text: `**⚠ Unknown skill** — \`${requested}\`\n\n${skillList(skills)}` };
  return { prompt: `/skill:${skill.name}${args.length > 0 ? ` ${args}` : ""}` };
}

/**
 * `/subagent:<name> <task>`: run a child session without a model turn in the
 * parent. The child still announces itself, so a client that supports subagent
 * sessions shows the same card a model-driven delegation would.
 */
async function subagentCommandOutcome(
  session: PiAcpSession,
  name: string,
  args: string,
): Promise<CommandOutcome> {
  const agentName = name.slice(SUBAGENT_COMMAND_PREFIX.length);
  if (args === "") return { text: `**Usage:** \`/${name} <task>\`` };
  const started = Date.now();
  const toolCallId = `user-subagent-${Date.now().toString(36)}`;
  const firstLine = args.split("\n", 1)[0] ?? agentName;
  session.emit({
    sessionUpdate: "tool_call",
    toolCallId,
    title: `${agentName}: ${firstLine.length > 60 ? `${firstLine.slice(0, 59)}…` : firstLine}`,
    name: "subagent",
    kind: "other",
    status: "in_progress",
    rawInput: { agent: agentName, task: args },
  });
  try {
    const { outcome, error } = await session.runSubagentCommand(agentName, args);
    if (error !== undefined || outcome === undefined) {
      session.emit({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { text: `**⚠ ${error ?? "the subagent returned no result"}**` };
    }
    session.emit({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: outcome.cancelled ? "failed" : "completed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: outcome.text === "" ? "(no text)" : outcome.text,
          },
        },
      ],
      rawOutput: { childSessionId: outcome.childSessionId, stopReason: outcome.stopReason },
    });
    return {
      text: [
        table([
          ["Agent", code(agentName)],
          ["Status", outcome.stopReason],
          ["Duration", formatDuration(Date.now() - started)],
          ["Tokens", outcome.stats.tokens.total.toLocaleString()],
          ["Cost", `$${outcome.stats.cost.toFixed(4)}`],
          ["Child session", code(outcome.childSessionId)],
        ]),
        "",
        outcome.text === "" ? "> The subagent produced no text." : outcome.text,
      ].join("\n"),
    };
  } catch (error: unknown) {
    session.emit({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
    return { text: `**⚠ Subagent failed** — ${errorMessage(error)}` };
  }
}

export async function runBuiltinCommand(
  session: PiAcpSession,
  name: string,
  args: string,
): Promise<CommandOutcome | undefined> {
  const pi = session.session;
  if (name.startsWith(SKILL_COMMAND_PREFIX)) return skillCommandOutcome(pi, name, args);
  if (name.startsWith(SUBAGENT_COMMAND_PREFIX)) return subagentCommandOutcome(session, name, args);
  switch (name) {
    case "status": {
      const model = pi.model;
      const usage = pi.getContextUsage();
      const stats = pi.getSessionStats();
      const rows = [
        ["Adapter", `pi-acp ${VERSION} (pi ${piInstallation().version})`],
        ["Model", model !== undefined ? `${modelValue(model)} (${model.name})` : "(none)"],
        ["Thinking", thinkingLabel(pi.thinkingLevel)],
        ["Approvals", session.currentApprovalMode],
        ["Auto-compaction", pi.autoCompactionEnabled ? "on" : "off"],
        ["Workspace", session.cwd],
        [
          "Workspace scope",
          session.additionalDirectoriesEnforced
            ? session.additionalDirectories.length > 0
              ? session.additionalDirectories.join(", ")
              : "cwd only"
            : "unbounded",
        ],
        ["Session", `${pi.sessionId}${pi.sessionFile !== undefined ? ` — ${pi.sessionFile}` : ""}`],
        [
          "Messages",
          `${stats.userMessages} user / ${stats.assistantMessages} assistant / ${stats.toolCalls} tool calls`,
        ],
        ["Tokens", `${stats.tokens.total.toLocaleString()} total (cost $${stats.cost.toFixed(4)})`],
        ...(usage !== undefined && usage.tokens !== null
          ? [
              [
                "Context",
                `${usage.tokens.toLocaleString()} / ${usage.contextWindow.toLocaleString()} (${usage.percent ?? 0}%)`,
              ],
            ]
          : []),
        ["Tools", pi.getActiveToolNames().join(", ")],
      ];
      const diagnostics = session.diagnostics;
      return {
        text: [
          table(rows),
          ...(diagnostics.length > 0
            ? ["", "**Diagnostics**", ...diagnostics.map((d) => `- ${d}`)]
            : []),
        ].join("\n"),
      };
    }
    case "compact": {
      try {
        const result = await pi.compact(args.length > 0 ? args : undefined);
        const after = result.estimatedTokensAfter;
        return {
          text: [
            table([
              ["Tokens before", result.tokensBefore.toLocaleString()],
              ...(after !== undefined
                ? [
                    ["Tokens after", `${after.toLocaleString()} (estimated)`],
                    ["Reduction", reduction(result.tokensBefore, after)],
                  ]
                : []),
            ]),
            "",
            "### Summary",
            "",
            result.summary,
          ].join("\n"),
        };
      } catch (error: unknown) {
        return { text: `**⚠ Compaction failed** — ${errorMessage(error)}` };
      }
    }
    case "session": {
      const stats = pi.getSessionStats();
      const t = stats.tokens;
      return {
        text: table([
          ["Session", code(stats.sessionId)],
          ...(stats.sessionFile !== undefined ? [["File", code(stats.sessionFile)]] : []),
          [
            "Messages",
            `${stats.totalMessages} total — ${stats.userMessages} user / ${stats.assistantMessages} assistant / ${stats.toolCalls} tool calls`,
          ],
          ["Input tokens", t.input.toLocaleString()],
          ["Output tokens", t.output.toLocaleString()],
          ["Cache read", t.cacheRead.toLocaleString()],
          ["Cache write", t.cacheWrite.toLocaleString()],
          ["Total tokens", t.total.toLocaleString()],
          ["Cost", `$${stats.cost.toFixed(4)}`],
        ]),
      };
    }
    case "export": {
      if (pi.getSessionStats().totalMessages === 0)
        return { text: "> Nothing to export yet — send a prompt first." };
      try {
        const path = await pi.exportToHtml(args.length > 0 ? args : undefined);
        return {
          text: table([
            ["Exported", code(path)],
            ["Size", fileSize(path)],
            ["Messages", pi.messages.length.toLocaleString()],
          ]),
        };
      } catch (error: unknown) {
        return { text: `**⚠ Export failed** — ${errorMessage(error)}` };
      }
    }
    case "command": {
      if (args.length === 0) return { text: "**Usage:** `/command <command>`" };
      const denial = session.shellDenial(args);
      if (denial !== undefined) return { text: `**⚠ Blocked** — ${denial}` };
      const started = Date.now();
      const toolCallId = `user-command-${Date.now().toString(36)}`;
      session.emit({
        sessionUpdate: "tool_call",
        toolCallId,
        title: args.split("\n", 1)[0] ?? "bash",
        name: "bash",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: args },
      });
      let output = "";
      try {
        const result = await pi.executeBash(args, (chunk) => {
          output += chunk;
          session.emit({
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: "in_progress",
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: `\`\`\`sh\n${output.replace(/\n+$/, "")}\n\`\`\`\n`,
                },
              },
            ],
          });
        });
        const failed = result.cancelled || (result.exitCode !== undefined && result.exitCode !== 0);
        session.emit({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: failed ? "failed" : "completed",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: `\`\`\`sh\n${result.output.replace(/\n+$/, "")}\n\`\`\`\n`,
              },
            },
          ],
          rawOutput: {
            output: result.output,
            exitCode: result.exitCode,
            cancelled: result.cancelled,
          },
        });
        const lines = result.output.split("\n").filter((line) => line.length > 0).length;
        return {
          text: table([
            ["Exit", result.cancelled ? "cancelled" : `${result.exitCode ?? "?"}`],
            ["Duration", formatDuration(Date.now() - started)],
            ["Output", `${lines} ${lines === 1 ? "line" : "lines"}`],
          ]),
        };
      } catch (error: unknown) {
        session.emit({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "failed",
          rawOutput: { error: errorMessage(error) },
        });
        return { text: `⚠ ${errorMessage(error)}` };
      }
    }
    default:
      return undefined;
  }
}
