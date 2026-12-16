import type {
  BackgroundMemberFile,
  BackgroundRunView,
} from "@pi-canopy/shared/background-runs/background-run";
import { mockRoute } from "./mock-route";

/** A member's prompt and output, by `<runId>/<key>/<file>`. */
export type MockMemberFiles = Record<string, string>;

export function memberFileKey(runId: string, key: string, file: BackgroundMemberFile): string {
  return `${runId}/${key}/${file}`;
}

export type BackgroundRunsMockOptions = {
  /** Each thread's background runs, oldest first. */
  backgroundRuns?: Record<string, BackgroundRunView[]>;
  memberFiles?: MockMemberFiles;
};

export type BackgroundRunsMockState = {
  backgroundRuns: Record<string, BackgroundRunView[]>;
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
    mockRoute("listBackgroundRuns", async ({ params }) => {
      await wait();
      return { runs: state.backgroundRuns[params.id] ?? [] };
    }),
    mockRoute("backgroundMemberFile", async ({ params }) => {
      await wait();
      const text = state.memberFiles[memberFileKey(params.runId, params.key, params.file)];
      return text === undefined ? { truncated: false } : { text, truncated: false };
    }),
  ];
}
