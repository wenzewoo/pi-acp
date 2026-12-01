/**
 * Native Pi session modes exposed over ACP.
 *
 * Modes are enforced twice: the session removes write tools from the active
 * loadout, and this inline extension blocks write/shell tool calls that still
 * arrive (for example from a tool that another tool calls directly).
 */

import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { SessionMode } from "@agentclientprotocol/sdk";

export const MODE_CODE = "code";
export const MODE_ASK = "ask";
export const MODE_ARCHITECT = "architect";

export const ACP_MODES: readonly SessionMode[] = [
	{
		id: MODE_CODE,
		name: "Code",
		description: "Full access: read, edit, write, and run shell commands",
	},
	{
		id: MODE_ASK,
		name: "Ask",
		description: "Read-only: inspect and explain without modifying files or running shell commands",
	},
	{
		id: MODE_ARCHITECT,
		name: "Architect",
		description: "Read-only planning: investigate and produce an implementation plan",
	},
];

const MODE_IDS = new Set(ACP_MODES.map((mode) => mode.id));

export function isSessionMode(value: string): boolean {
	return MODE_IDS.has(value);
}

export function isReadOnlyMode(mode: string): boolean {
	return mode === MODE_ASK || mode === MODE_ARCHITECT;
}

/** Tools that can mutate the workspace or execute arbitrary commands. */
export const READ_ONLY_BLOCKED_TOOLS: ReadonlySet<string> = new Set([
	"edit",
	"write",
	"bash",
	"powershell",
]);

function modePrompt(mode: string): string | undefined {
	if (mode === MODE_CODE) {
		return [
			"[ACP SESSION MODE: CODE]",
			"You are in Code mode with full access: read, edit, write, and run shell commands.",
			"When the plan tool is available, use it for multi-step tasks and keep every step's status current.",
		].join("\n");
	}
	if (mode === MODE_ASK) {
		return [
			"[ACP SESSION MODE: ASK]",
			"You are in Ask mode, a read-only mode.",
			"Do not modify files, do not run shell commands, and do not ask to switch tools.",
			"Investigate the workspace with read, grep, find, and ls, then answer the user's question.",
		].join("\n");
	}
	if (mode === MODE_ARCHITECT) {
		return [
			"[ACP SESSION MODE: ARCHITECT]",
			"You are in Architect mode, a read-only planning mode.",
			"Do not modify files or run shell commands.",
			"Investigate the workspace, identify constraints and risks, and produce a concrete implementation plan.",
			"When the plan tool is available, record the plan with it and keep every step's status current.",
		].join("\n");
	}
	return undefined;
}

export function createModeExtension(getMode: () => string): InlineExtension {
	return {
		name: "acp-modes",
		hidden: true,
		factory(pi: ExtensionAPI): void {
			pi.on("before_agent_start", async (event) => {
				const prompt = modePrompt(getMode());
				if (prompt === undefined) return;
				return { systemPrompt: `${event.systemPrompt}\n\n${prompt}` };
			});

			pi.on("tool_call", async (event) => {
				if (!isReadOnlyMode(getMode())) return;
				if (!READ_ONLY_BLOCKED_TOOLS.has(event.toolName)) return;
				return {
					block: true,
					reason:
						`ACP ${getMode()} mode is read-only; "${event.toolName}" is blocked. ` +
						"Switch to Code mode in the client to make changes.",
				};
			});
		},
	};
}
