import type { SyncStatus } from "@/features/sync/sync-client";
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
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

/** Model row: the project's default model, or the note that the global default applies. */
export function modelText(model: ModelRef | undefined): string {
  return model === undefined ? "Global default" : model.id;
}
