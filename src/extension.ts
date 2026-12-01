/**
 * Pi plugin surface for ACP.
 *
 * Normal Pi sessions load this extension so `pi config` and `/acp` show the
 * integration. Server mode is entered only through the `pi acp` launcher,
 * which starts Pi with `--acp` and sets PI_ACP_SERVER=1.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { startAcpServerFromPlugin } from "./plugin-server.ts";

export default function piAcpPlugin(pi: ExtensionAPI): void | Promise<never> {
  // Sessions created inside the ACP server are ordinary Pi sessions; they do
  // not need the ACP plugin surface again.
  if (process.env["PI_ACP_ACTIVE"] === "1") return;

  pi.registerFlag("acp", {
    description: "Run Pi as an ACP (Agent Client Protocol) server on stdio (use `pi acp`)",
    type: "boolean",
    default: false,
  });

  pi.registerCommand("acp", {
    description: "Show how to connect this Pi installation to an ACP client",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        "ACP server: run `pi acp` from your editor's agent-server configuration. " +
          "The server speaks Agent Client Protocol 1 over stdio and uses this Pi installation's models, sessions, extensions, skills, and MCP servers.",
        "info",
      );
    },
  });

  if (process.env["PI_ACP_SERVER"] === "1" && process.env["PI_ACP_ACTIVE"] !== "1") {
    return startAcpServerFromPlugin();
  }
}
