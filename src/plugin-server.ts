/**
 * Entry point used when the Pi plugin is launched as `pi acp`.
 *
 * Pi's extension API can register tools, commands, flags, and event handlers,
 * but it has no "run a stdio server instead of the TUI" hook. The plugin
 * therefore exposes the `--acp` flag and blocks startup in its factory when
 * the `pi acp` launcher asks for server mode. Pi never reaches its TUI or RPC
 * startup, stdout stays reserved for ACP, and the whole adapter keeps running
 * inside the same Pi process.
 */

import { logError } from "./log.ts";
import { loadPiHost } from "./pi/host.ts";
import { serve } from "./server.ts";
import { resolveSettings } from "./settings.ts";

let started = false;

export async function startAcpServerFromPlugin(): Promise<never> {
  if (started) return new Promise<never>(() => {});
  started = true;

  // The ACP server creates Pi sessions in this same process. Their resource
  // loader discovers this plugin too, so clear the launcher marker before any
  // child session boots; otherwise the plugin would try to start a second
  // server and block that session forever.
  process.env["PI_ACP_ACTIVE"] = "1";
  delete process.env["PI_ACP_SERVER"];

  const settings = resolveSettings([]);
  await loadPiHost({ explicit: settings.piPackageDir });

  const server = serve({ settings });
  let shuttingDown = false;
  const shutdown = (code: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void server.agent
      .dispose()
      .catch((error: unknown) => logError(`teardown failed: ${String(error)}`))
      .finally(() => process.exit(code));
  };

  process.stdin.on("end", () => shutdown(0));
  process.stdin.on("close", () => shutdown(0));
  process.stdout.on("error", () => shutdown(0));
  process.on("SIGINT", () => shutdown(130));
  process.on("SIGTERM", () => shutdown(143));
  void server.closed.finally(() => shutdown(0));

  return new Promise<never>(() => {});
}
