/**
 * Slash command surface published as ACP `available_commands_update`: the adapter's
 * own commands, the prompt templates the user wrote, and one command per skill.
 * pi's native slash commands, commands registered by extensions and templates
 * shipped by packages stay with pi and are not advertised.
 */

import type { AvailableCommand } from "@agentclientprotocol/sdk";
import type { PromptTemplate, Skill } from "@earendil-works/pi-coding-agent";

export interface BuiltinCommand extends AvailableCommand {
  name: string;
  description: string;
}

/**
 * Commands advertised over ACP. Only what the adapter implements itself is
 * listed: model and thinking are ACP config options, session titles are
 * derived from the first prompt, and steering/queues live on pi's own surfaces.
 */
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: "status", description: "Show adapter, model, and session status" },
  {
    name: "compact",
    description: "Compact the conversation context",
    input: { hint: "[custom instructions]" },
  },
  { name: "session", description: "Show session statistics (messages, tokens, cost, file)" },
  { name: "export", description: "Export the session to HTML", input: { hint: "[output path]" } },
  {
    name: "command",
    description: "Run a shell command in the session cwd (output added to context)",
    input: { hint: "<command>" },
  },
];

/** Prefix for one advertised command per skill: `/skills:<name> [instructions]`. */
export const SKILL_COMMAND_PREFIX = "skills:";

export function isBuiltinCommand(name: string): boolean {
  return (
    BUILTIN_COMMANDS.some((command) => command.name === name) ||
    name.startsWith(SKILL_COMMAND_PREFIX)
  );
}

/**
 * pi's own auth commands. They are never advertised (not in BUILTIN_COMMANDS)
 * and never reach the model or pi's native command — a prompt for one gets a
 * plain "isn't available over ACP" agent message and ends the turn with
 * `end_turn`, credentials untouched (claude-agent-acp semantics).
 */
const NATIVE_AUTH_COMMANDS = new Set(["login", "logout"]);

export function isNativeAuthCommand(name: string): boolean {
  return NATIVE_AUTH_COMMANDS.has(name);
}

export interface ParsedSlashCommand {
  name: string;
  args: string;
}

export function parseSlashCommand(text: string): ParsedSlashCommand | undefined {
  const trimmed = text.trimStart();
  const match = /^\/([A-Za-z0-9][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (match === null || match[1] === undefined) return undefined;
  return { name: match[1], args: (match[2] ?? "").trim() };
}

/**
 * Adapter commands, the prompt templates the user wrote, and one flat command per
 * skill. Skills are advertised individually (`/skills:<name>`) rather than behind a
 * `skills` command or a picker: most ACP clients render no second level, so the
 * command list is the menu.
 *
 * Extension-registered commands and prompt templates that a package ships are left
 * out: those belong to plugins, not to the user's own command set.
 */
export function availableCommandsFor(
  skills: readonly Skill[],
  prompts: readonly PromptTemplate[],
): AvailableCommand[] {
  const list: AvailableCommand[] = [...BUILTIN_COMMANDS];
  const seen = new Set(list.map((command) => command.name));
  const push = (command: AvailableCommand): void => {
    if (seen.has(command.name)) return;
    seen.add(command.name);
    list.push(command);
  };
  for (const template of prompts) {
    if (template.sourceInfo.origin === "package") continue;
    push({
      name: template.name,
      description: template.description || `${template.name} (${template.sourceInfo.source})`,
      ...(template.argumentHint === undefined ? {} : { input: { hint: template.argumentHint } }),
      _meta: { pi: { source: "prompt", path: template.filePath } },
    });
  }
  for (const skill of skills) {
    push({
      name: `${SKILL_COMMAND_PREFIX}${skill.name}`,
      description: skill.description,
      input: { hint: "instructions for the skill" },
      _meta: { pi: { source: "skill", path: skill.filePath } },
    });
  }
  return list;
}
