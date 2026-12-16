import type { DenyEntry, EngineStatus } from "@pi-canopy/shared/engine/engine-status";
import { mockRoute } from "./mock-route";

const PROCESS_STATE = "keeps process-wide state that breaks with two sessions in one host";
const HEADLESS = "does nothing without a terminal, or writes to stdout";

const TREE_DEFAULTS: DenyEntry[] = [
  { extension: "idle", reason: PROCESS_STATE, origin: "default" },
  { extension: "subagents", reason: PROCESS_STATE, origin: "default" },
  { extension: "pi-notify.ts", reason: HEADLESS, origin: "default" },
  { extension: "pi-vim", reason: HEADLESS, origin: "default" },
];
const INTERACTIVE_DEFAULTS: DenyEntry[] = [
  { extension: "pi-notify.ts", reason: HEADLESS, origin: "default" },
  { extension: "pi-vim", reason: HEADLESS, origin: "default" },
];

/** A bundled release with one Terminal host and one draining tree host. */
export function mockEngineStatus(now = Date.now()): EngineStatus {
  return {
    pi: { source: "installed", version: "1.10.0" },
    testedRange: ">=1.10.0 <1.11.0",
    cacheFix: "hook",
    hosts: [
      {
        hostId: "interactive-1a2b3c4d",
        class: "interactive",
        pid: 41_022,
        piVersion: "1.10.0",
        state: "running",
        sessions: 2,
        rssBytes: 212 * 1024 * 1024,
        startedAt: now - 3 * 60 * 60 * 1000,
      },
      {
        hostId: "tree-5e6f7a8b",
        class: "tree",
        pid: 41_310,
        piVersion: "1.9.4",
        state: "draining",
        sessions: 1,
        rssBytes: 388 * 1024 * 1024,
        startedAt: now - 26 * 60 * 60 * 1000,
      },
    ],
    denyLists: { interactive: INTERACTIVE_DEFAULTS, tree: TREE_DEFAULTS },
    defaultDenyLists: { interactive: INTERACTIVE_DEFAULTS, tree: TREE_DEFAULTS },
  };
}

export type EngineMockOptions = {
  /** Settings → pi engine; defaults to `mockEngineStatus()`. */
  engineStatus?: EngineStatus;
  /** The roots of Durable trees archived read-only (S45); none by default. */
  archivedRootIds?: readonly string[];
};

export type EngineMockState = {
  engineStatus: EngineStatus;
  archivedRootIds: readonly string[];
};

export function engineMockState(options: EngineMockOptions): EngineMockState {
  return {
    engineStatus: structuredClone(options.engineStatus ?? mockEngineStatus()),
    archivedRootIds: options.archivedRootIds ?? [],
  };
}

export function engineHandlers({
  state,
  wait,
}: {
  state: EngineMockState;
  wait: () => Promise<void>;
}) {
  return [
    mockRoute("engineStatus", async () => {
      await wait();
      return state.engineStatus;
    }),
    mockRoute("listArchivedRoots", async () => {
      await wait();
      return {
        roots: state.archivedRootIds.map((rootId) => ({
          rootId,
          title: rootId,
          exportedAt: Date.UTC(2026, 11, 16),
        })),
      };
    }),
    mockRoute("setDenyList", async ({ body }) => {
      await wait();
      state.engineStatus.denyLists[body.hostClass] = body.entries;
      return state.engineStatus;
    }),
  ];
}
