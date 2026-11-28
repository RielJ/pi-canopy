/**
 * Tree workflow U1: the log behind the chat header's gate line. It returns the tail of each failed
 * command's log, reading only files inside the check-log folder, since the path comes from a
 * thread doc.
 */
import { readFile } from "node:fs/promises";
import { relative, resolve, isAbsolute } from "node:path";
import type { GateLogResponse, GateRecord } from "@pi-canopy/shared/gate/gate";

/** The check queue's log folder, under the data dir. */
export const CHECK_LOG_DIR = "check-logs";

/** Lines kept from the end of each log. */
export const GATE_LOG_TAIL_LINES = 200;

/** Inside `dir`, not `dir` itself and not outside it through `..`. */
function isInside(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function tail(text: string, lines: number): string {
  const all = text.trimEnd().split("\n");
  return all.length <= lines ? all.join("\n") : all.slice(-lines).join("\n");
}

export async function readGateLog(input: {
  readonly gate: GateRecord | undefined;
  readonly logDir: string;
  readonly tailLines?: number;
}): Promise<GateLogResponse> {
  const lines = input.tailLines ?? GATE_LOG_TAIL_LINES;
  const failed = input.gate?.failed ?? [];
  const entries = await Promise.all(
    failed.map(async ({ command, exitCode, head, logPath }) => {
      if (logPath === "" || !isInside(input.logDir, logPath))
        return { command, exitCode, log: head };
      try {
        return { command, exitCode, log: tail(await readFile(logPath, "utf8"), lines) };
      } catch {
        // Removed, or never written: the head the gate kept is the best we have.
        return { command, exitCode, log: head };
      }
    }),
  );
  return { entries };
}
