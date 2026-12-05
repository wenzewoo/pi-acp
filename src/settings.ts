/**
 * Adapter settings: flags win over environment variables, which win over defaults.
 */

import { isAbsolute, resolve } from "node:path";
import { isIconStyle, type IconStyle } from "./acp/turn-stats.ts";

export interface Settings {
  /** pi agent dir (`~/.pi/agent`). */
  agentDir: string | undefined;
  /** `provider/model[:thinking]` override for new sessions. */
  model: string | undefined;
  /** Explicit `@earendil-works/pi-coding-agent` installation to run on. */
  piPackageDir: string | undefined;
  /** Trust every project cwd (loads `.pi/` extensions) without a stored decision. */
  trustProjects: boolean;
  /** Use the client's fs/terminal capabilities when advertised. */
  delegation: boolean;
  /** Ask the client to approve bash/write/edit before they run. */
  approvals: boolean;
  /** Register the `subagent` tool so the model can run tasks in subagents. */
  subagents: boolean;
  /** Glyphs on the turn-stats line; undefined probes the local font list. */
  turnStatsIcons: IconStyle | undefined;
  /** Custom session directory (pi `--session-dir`). */
  sessionDir: string | undefined;
}

export class SettingsError extends Error {}

export const HELP_TEXT = `pi-acp — Agent Client Protocol server for Pi

Usage: pi-acp [options]
       pi-acp --terminal-login       Launch the Pi login flow
       pi-acp --version | --help

Options:
  --agent-dir <path>        Pi config dir (default ~/.pi/agent; env PI_CODING_AGENT_DIR)
  --model <provider/id>     Model for new sessions (env PI_ACP_MODEL)
  --pi-package-dir <path>   Pi installation to run on (env PI_ACP_PI_PACKAGE_DIR)
  --session-dir <path>      Session storage dir (env PI_ACP_SESSION_DIR)
  --trust-projects          Load project .pi/ resources everywhere (env PI_ACP_TRUST_PROJECTS=1)
  --no-delegation           Never use client fs/terminal delegation (env PI_ACP_DELEGATION=0)
  --no-approvals            Run bash/write/edit without client approval (env PI_ACP_APPROVALS=0)
  --no-subagents            Do not register the subagent tool (env PI_ACP_SUBAGENTS=0)
  --turn-stats-icons <s>    Glyphs on the turn-stats line: nerd | emoji
                            (env PI_ACP_TURN_STATS_ICONS; default: probe local fonts)

The server speaks ACP protocol version 1 over stdio. Diagnostics go to stderr;
PI_ACP_DEBUG=1 enables verbose stderr logging.
`;

function envFlag(name: string): boolean | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  return !(value === "0" || value.toLowerCase() === "false" || value.toLowerCase() === "off");
}

export function resolveSettings(argv: readonly string[]): Settings {
  let agentDir = process.env["PI_CODING_AGENT_DIR"];
  let model = process.env["PI_ACP_MODEL"];
  let piPackageDir = process.env["PI_ACP_PI_PACKAGE_DIR"];
  let sessionDir = process.env["PI_ACP_SESSION_DIR"];
  let trustProjects = envFlag("PI_ACP_TRUST_PROJECTS") ?? false;
  let delegation = envFlag("PI_ACP_DELEGATION") ?? true;
  let approvals = envFlag("PI_ACP_APPROVALS") ?? true;
  let subagents = envFlag("PI_ACP_SUBAGENTS") ?? true;
  let turnStatsIcons: IconStyle | undefined;
  const iconsEnv = process.env["PI_ACP_TURN_STATS_ICONS"];
  if (iconsEnv !== undefined && isIconStyle(iconsEnv)) turnStatsIcons = iconsEnv;

  const take = (index: number, flag: string): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new SettingsError(`${flag} requires a value`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const v = take(i, flag);
      i += 1;
      return v;
    };
    switch (flag) {
      case "--agent-dir":
        agentDir = value();
        break;
      case "--model":
        model = value();
        break;
      case "--pi-package-dir":
        piPackageDir = value();
        break;
      case "--session-dir":
        sessionDir = value();
        break;
      case "--trust-projects":
        trustProjects = true;
        break;
      case "--no-delegation":
        delegation = false;
        break;
      case "--no-approvals":
        approvals = false;
        break;
      case "--no-subagents":
        subagents = false;
        break;
      case "--turn-stats-icons": {
        const style = value();
        if (!isIconStyle(style)) throw new SettingsError(`${flag} must be nerd or emoji`);
        turnStatsIcons = style;
        break;
      }
      case "--terminal-login":
      case "--version":
      case "--help":
        break;
      default:
        throw new SettingsError(`unknown option: ${arg}`);
    }
  }

  return {
    agentDir:
      agentDir !== undefined ? (isAbsolute(agentDir) ? agentDir : resolve(agentDir)) : undefined,
    model,
    piPackageDir:
      piPackageDir !== undefined
        ? isAbsolute(piPackageDir)
          ? piPackageDir
          : resolve(piPackageDir)
        : undefined,
    trustProjects,
    delegation,
    approvals,
    subagents,
    turnStatsIcons,
    sessionDir:
      sessionDir !== undefined
        ? isAbsolute(sessionDir)
          ? sessionDir
          : resolve(sessionDir)
        : undefined,
  };
}
