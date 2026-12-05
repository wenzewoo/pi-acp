/**
 * Subagent definitions: markdown files with YAML frontmatter.
 *
 * User agents live in `<agent dir>/agents/*.md`. Project agents live in the
 * nearest `.pi/agents` directory and are only offered when the project is
 * trusted, because they are repo-controlled prompts.
 */

import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { dirname, join } from "node:path";
import { piSdk } from "../../pi/api.ts";

export type AgentScope = "user" | "project" | "both";

export interface SubagentConfig {
  name: string;
  description: string;
  /** Allowlist for the child session; omitted keeps pi's default tool selection. */
  tools?: string[];
  /** `provider/id[:thinking]`; omitted inherits the parent's model and thinking level. */
  model?: string;
  /** Appended to the child's default system prompt. */
  systemPrompt: string;
  source: "user" | "project";
  filePath: string;
}

export interface DiscoveredAgents {
  agents: SubagentConfig[];
  projectDir?: string;
}

/** Raw frontmatter: `parseFrontmatter` runs a real YAML parser, so values are unknown. */
type AgentFrontmatter = {
  name?: unknown;
  description?: unknown;
  tools?: unknown;
  model?: unknown;
};

/**
 * Both `tools: read, bash` and `tools: [read, bash]` are valid YAML and both are
 * in use. Anything else yields no allowlist instead of throwing: a single bad
 * file must not remove every other agent.
 */
function toolList(value: unknown): string[] | undefined {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const tools = raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return tools.length > 0 ? tools : undefined;
}

function loadDirectory(dir: string, source: "user" | "project"): SubagentConfig[] {
  if (!existsSync(dir)) return [];
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const agents: SubagentConfig[] = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".md")) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const filePath = join(dir, entry.name);
    let content: string;
    try {
      content = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const { frontmatter, body } = piSdk.parseFrontmatter<AgentFrontmatter>(content);
    const { name, description } = frontmatter;
    if (typeof name !== "string" || name.trim() === "") continue;
    if (typeof description !== "string" || description.trim() === "") continue;
    agents.push({
      name: name.trim(),
      description: description.trim(),
      tools: toolList(frontmatter.tools),
      model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
      systemPrompt: body,
      source,
      filePath,
    });
  }
  return agents;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Nearest `.pi/agents` directory at or above `cwd`. */
export function nearestProjectAgentsDir(cwd: string): string | undefined {
  let current = cwd;
  for (;;) {
    const candidate = join(current, piSdk.CONFIG_DIR_NAME, "agents");
    if (isDirectory(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Agents visible from `cwd`. Project agents override user agents with the same
 * name, mirroring how pi resolves `.pi/` resources over the agent dir.
 */
export function discoverSubagents(options: {
  cwd: string;
  agentDir: string;
  scope: AgentScope;
}): DiscoveredAgents {
  const userAgents =
    options.scope === "project" ? [] : loadDirectory(join(options.agentDir, "agents"), "user");
  const projectDir = options.scope === "user" ? undefined : nearestProjectAgentsDir(options.cwd);
  const projectAgents = projectDir === undefined ? [] : loadDirectory(projectDir, "project");

  const byName = new Map<string, SubagentConfig>();
  if (options.scope === "user") {
    for (const agent of userAgents) byName.set(agent.name, agent);
  } else if (options.scope === "project") {
    for (const agent of projectAgents) byName.set(agent.name, agent);
  } else {
    for (const agent of userAgents) byName.set(agent.name, agent);
    for (const agent of projectAgents) byName.set(agent.name, agent);
  }
  return {
    agents: [...byName.values()].sort((left, right) => left.name.localeCompare(right.name)),
    ...(projectDir !== undefined ? { projectDir } : {}),
  };
}
