/**
 * Pi plugin surface for ACP.
 *
 * The ACP server itself is the standalone `pi-acp` command (see `src/bin.ts`).
 * This extension only adds a `/acp` command so an interactive Pi session can
 * show how to connect an ACP client.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function piAcpPlugin(pi: ExtensionAPI): void {
  pi.registerCommand("acp", {
    description: "Show how to connect this Pi installation to an ACP client",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        "ACP server: run `pi-acp` from your editor's agent-server configuration. " +
          "The server speaks Agent Client Protocol 1 over stdio and uses this Pi installation's models, sessions, extensions, skills, and MCP servers.",
        "info",
      );
    },
  });
}
