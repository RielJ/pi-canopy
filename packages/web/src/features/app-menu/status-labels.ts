import type { SyncStatus } from "@/features/sync/sync-client";
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import { formatDistanceStrict } from "date-fns";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";

/** The colour of a status dot, mapped to the `--status-*` tokens. */
export type DotTone = "done" | "attention" | "failed" | "running" | "neutral";

export type StatusValue = { readonly text: string; readonly tone: DotTone };

/** Server row (FR-U1): the sync socket's state as Connected, Reconnecting or Offline. */
export function serverValue(status: SyncStatus): StatusValue {
  switch (status) {
    case "open":
      return { text: "Connected", tone: "done" };
    case "connecting":
    case "reconnecting":
      return { text: "Reconnecting", tone: "attention" };
    case "auth-lost":
    case "failed":
    case "closed":
      return { text: "Offline", tone: "failed" };
  }
}

/** Runs row: `n running`, or Idle. */
export function runsValue(status: Pick<StatusView, "running">): StatusValue {
  return status.running > 0
    ? { text: `${status.running} running`, tone: "running" }
    : { text: "Idle", tone: "neutral" };
}

/** Queue row: the project's queued builds, then running/cap across all projects (FR-Q1). */
export function queueText(status: Pick<StatusView, "queued" | "globalRunning" | "globalCap">) {
  return `${status.queued} queued · ${status.globalRunning}/${status.globalCap}`;
}

/**
 * Version row: `<short sha> · updated <n> ago` in a release, with the full build time for a
 * `title`. In a working tree (no release) the plain `commit`.
 */
export function versionValue(
  status: Pick<StatusView, "commit" | "release">,
  now: number,
): { readonly text: string; readonly title: string | undefined } {
  const release = status.release;
  if (release === null || release === undefined) return { text: status.commit, title: undefined };
  const built = Date.parse(release.builtAt);
  return {
    text: `${release.sha.slice(0, 7)} · updated ${agoText(built, now)}`,
    title: `${release.sha} · built ${new Date(built).toLocaleString()}`,
  };
}

/** "just now", or "5 min ago", "2 h ago", "3 d ago". */
function agoText(at: number, now: number): string {
  if (now - at < 60_000) return "just now";
  const distance = formatDistanceStrict(at, now, { roundingMethod: "floor" })
    .replace(/ minutes?/, " min")
    .replace(/ hours?/, " h")
    .replace(/ days?/, " d");
  return `${distance} ago`;
}

/** Model row: the project's default model, or the note that the global default applies. */
export function modelText(model: ModelRef | undefined): string {
  return model === undefined ? "Global default" : model.id;
}
