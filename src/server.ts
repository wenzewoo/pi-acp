/**
 * Transport wiring: ACP JSON-RPC over stdio (or an injected stream).
 */

import { AgentSideConnection, ndJsonStream, type Stream } from "@agentclientprotocol/sdk";
import { write as writeFd } from "node:fs";
import { Readable } from "node:stream";
import { PiAcpAgent, type PiAcpAgentOptions } from "./acp/agent.ts";
import { RequestIdTracker, tapRequestIds } from "./acp/request-ids.ts";
import { errorMessage, logDebug, logWarn } from "./log.ts";

export interface ServerHandle {
  agent: PiAcpAgent;
  connection: AgentSideConnection;
  /** Resolves when the connection closes and sessions are torn down. */
  closed: Promise<void>;
}

/**
 * A piped stdout is non-blocking, so a burst of session updates can fill the
 * client's pipe and make `write` fail with `EAGAIN`. That is backpressure, not
 * a broken connection: rejecting it truncates the NDJSON frame mid-line, the
 * client answers with a JSON-RPC parse error, drops the transport, and every
 * pending request (`session/load`, `session/prompt`, ...) fails with
 * "Incoming transport closed". Retry the remainder instead.
 */
const TRANSIENT_WRITE_CODES = new Set(["EAGAIN", "EWOULDBLOCK", "ENOBUFS"]);
const TRANSIENT_WRITE_RETRY_MS = 5;

function isTransientWriteError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_WRITE_CODES.has(code);
}

function writeFdChunk(
  fd: number,
  buffer: Buffer,
  offset: number,
): Promise<{ written: number; error: unknown }> {
  return new Promise((resolve) => {
    writeFd(fd, buffer, offset, buffer.length - offset, null, (error, written) => {
      resolve({ written: error === null ? written : (written ?? 0), error });
    });
  });
}

export async function writeFdAll(fd: number, buffer: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const { written, error } = await writeFdChunk(fd, buffer, offset);
    offset += written;
    if (error === null || error === undefined) {
      if (written <= 0) throw new Error("stdout write returned no bytes");
      continue;
    }
    if (!isTransientWriteError(error)) throw error;
    logDebug(
      `stdout backpressure (${errorMessage(error)}); retrying ${buffer.length - offset} bytes`,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, TRANSIENT_WRITE_RETRY_MS));
  }
}

export function stdioStream(): Stream {
  // Pi's non-interactive startup replaces process.stdout.write with a writer
  // that redirects to stderr. Write the protocol to file descriptor 1 instead,
  // which keeps ACP bytes on stdout whether the plugin runs through Pi or the
  // standalone bin entry point.
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      return writeFdAll(1, Buffer.from(chunk));
    },
  });
  return ndJsonStream(output, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
}

export function serve(options: PiAcpAgentOptions & { stream?: Stream }): ServerHandle {
  const requestIds = new RequestIdTracker();
  const stream = tapRequestIds(options.stream ?? stdioStream(), requestIds);
  let agent!: PiAcpAgent;
  const connection = new AgentSideConnection((conn) => {
    agent = new PiAcpAgent(conn, { ...options, requestIds });
    return agent;
  }, stream);
  const closed = connection.closed
    .catch((error: unknown) => {
      logWarn(`connection closed with an error: ${errorMessage(error)}`);
    })
    .then(() => agent.dispose());
  return { agent, connection, closed };
}
