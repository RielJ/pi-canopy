import type {
  BackgroundMemberFile,
  BackgroundRun,
} from "@pi-canopy/shared/contract/background-runs/background-runs";
import type { GraphPatchMessage } from "@pi-canopy/shared/sync/messages";
import { mockContractRoute } from "./mock-route";

/** A member's prompt and output, by `<runId>/<key>/<file>`. */
export type MockMemberFiles = Record<string, string>;

export function memberFileKey(runId: string, key: string, file: BackgroundMemberFile): string {
  return `${runId}/${key}/${file}`;
}

export type BackgroundRunsMockOptions = {
  /** Each thread's background runs, oldest first. */
  backgroundRuns?: Record<string, BackgroundRun[]>;
  memberFiles?: MockMemberFiles;
};

export type BackgroundRunsMockState = {
  backgroundRuns: Record<string, BackgroundRun[]>;
  memberFiles: MockMemberFiles;
};

export function backgroundRunsMockState(
  options: BackgroundRunsMockOptions,
): BackgroundRunsMockState {
  return {
    backgroundRuns: structuredClone(options.backgroundRuns ?? {}),
    memberFiles: { ...options.memberFiles },
  };
}

export function backgroundRunsHandlers({
  state,
  wait,
}: {
  state: BackgroundRunsMockState;
  wait: () => Promise<void>;
}) {
  return [
    mockContractRoute("listBackgroundRuns", async ({ params }) => {
      await wait();
      return { runs: state.backgroundRuns[params.id] ?? [] };
    }),
    mockContractRoute("backgroundMemberFile", async ({ params }) => {
      await wait();
      const text = state.memberFiles[memberFileKey(params.runId, params.key, params.file)];
      return text === undefined ? { truncated: false } : { text, truncated: false };
    }),
  ];
}

/** Like the server: each node's runs with a member still running show as badges on its card. */
export function withRunBadges(
  patch: GraphPatchMessage,
  backgroundRuns: Record<string, BackgroundRun[]>,
): GraphPatchMessage {
  if (patch.upsertNodes === undefined) return patch;
  return {
    ...patch,
    upsertNodes: patch.upsertNodes.map((node) => {
      const badges = (backgroundRuns[node.id] ?? []).flatMap((run) => {
        const finished = run.members.filter((m) => m.status !== "running").length;
        const total = run.members.length;
        return total === 0 || finished === total
          ? []
          : [{ runId: run.runId, kind: run.kind, finished, total }];
      });
      return badges.length === 0 ? node : { ...node, backgroundRuns: badges };
    }),
  };
}
