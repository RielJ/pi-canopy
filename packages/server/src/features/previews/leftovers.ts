/**
 * What a crashed or killed server leaves behind, and the boot step that clears it.
 *
 * - Commands: each one carries `PI_CANOPY_NODE=<serverKey>-preview:<threadId>` (the node-process
 *   tag, `@/features/runs/processes/node-processes`). The `-preview` key keeps the node reaper,
 *   which matches `<serverKey>:`, away from previews, and keeps previews away from nodes.
 * - Published ports: Tailscale Serve keeps `--bg` entries across restarts, so the publisher
 *   turns off the ones in the preview range that it would have written.
 */
import {
  listTaggedProcesses,
  NODE_PROCESS_ENV,
  stopProcesses,
  type TaggedProcess,
} from "@/features/runs/processes/node-processes";

/** The proxy ports previews use: 8 at a time. */
export const PREVIEW_PORTS = { from: 7431, to: 7438 } as const;

export function previewProcessKey(serverKey: string): string {
  return `${serverKey}-preview`;
}

/** The environment that tags a thread's preview command. */
export function previewProcessEnv(serverKey: string, threadId: string): Record<string, string> {
  return { [NODE_PROCESS_ENV]: `${previewProcessKey(serverKey)}:${threadId}` };
}

export async function clearLeftovers({
  serverKey,
  unpublishAll,
  list = listTaggedProcesses,
  stop = stopProcesses,
  log,
}: {
  serverKey: string;
  /** Turns off the published preview ports; null without Tailscale. */
  unpublishAll: (() => Promise<number[]>) | null;
  list?: (key: string) => Promise<readonly TaggedProcess[]>;
  stop?: (pids: readonly number[]) => Promise<number>;
  log: (message: string) => void;
}): Promise<void> {
  const [ports, stopped] = await Promise.all([
    unpublishAll?.() ?? Promise.resolve([]),
    list(previewProcessKey(serverKey)).then((found) =>
      found.length === 0 ? 0 : stop(found.map((each) => each.pid)),
    ),
  ]);
  if (ports.length > 0)
    log(`turned off ${ports.length} leftover preview port(s): ${ports.join(", ")}`);
  if (stopped > 0) log(`stopped ${stopped} leftover preview process(es)`);
}
