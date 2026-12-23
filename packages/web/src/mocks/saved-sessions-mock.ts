import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { SavedSessionView, SessionOfTabResponse } from "@pi-canopy/shared/tree/saved-sessions";
import type { ChatListItem } from "./chat-list-item";
import { mockContractRoute, mockError } from "./mock-route";
import type { RootSummary } from "./root-summary";
import { type ThreadView, threadView, userEntry } from "./thread-fixtures";
import { treeSummaryOf } from "./tree-summary";

export type SavedSessionsMockOptions = {
  /** What the harness saved itself, newest first; every project lists them. */
  savedSessions?: SavedSessionView[];
  /** The session each old Terminal tab became, by tab id. */
  sessionsOfTabs?: Record<string, SessionOfTabResponse>;
};

export type SavedSessionsMockState = {
  savedSessions: SavedSessionView[];
  sessionsOfTabs: Record<string, SessionOfTabResponse>;
};

export function savedSessionsMockState(options: SavedSessionsMockOptions): SavedSessionsMockState {
  return {
    savedSessions: structuredClone(options.savedSessions ?? []),
    sessionsOfTabs: { ...options.sessionsOfTabs },
  };
}

/** Resuming makes a root of one idle head, once per saved session, as on the server. */
export function savedSessionsHandlers({
  state,
  wait,
}: {
  state: SavedSessionsMockState & {
    roots: RootSummary[];
    threads: ChatListItem[];
    threadViews: Record<string, ThreadView>;
  };
  wait: () => Promise<void>;
}) {
  return [
    mockContractRoute("listSavedSessions", async () => {
      await wait();
      return { sessions: state.savedSessions };
    }),
    mockContractRoute("sessionOfTab", async ({ params }) => {
      await wait();
      return (
        state.sessionsOfTabs[params.tabId] ??
        mockError({ status: 404, code: "not_found", message: "No session for this tab." })
      );
    }),
    mockContractRoute("resumeSession", async ({ body }) => {
      await wait();
      const saved = state.savedSessions.find(({ savedId }) => savedId === body.savedId);
      if (saved === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such session." });
      }
      const existing = state.roots.find(({ id }) => id === saved.threadId);
      if (existing !== undefined) return { tree: treeSummaryOf(existing) };
      const now = Date.now();
      const id = `resumed-${state.roots.length + 1}`;
      const title = saved.name ?? saved.firstMessage;
      const root: RootSummary = {
        id,
        title,
        repo: { path: "/code/resumed", baseBranch: "main", baseSha: "0000000" },
        baseShortSha: "0000000",
        createdAt: now,
        lastActivityAt: now,
        threadCount: 1,
        statusCounts: { idle: 1 },
      };
      state.roots.push(root);
      state.threads.push({
        id,
        rootId: id,
        parentId: null,
        kind: "head",
        title,
        mode: "discuss",
        lifecycle: "active",
        archived: false,
        messageCount: saved.messageCount,
        status: { kind: "idle" },
        dependsOn: [],
        pulledFrom: [],
        settings: defaultRunSettingsView(),
        lastActivityAt: now,
      });
      state.threadViews[id] = threadView({ entries: [userEntry(1, saved.firstMessage)] });
      saved.threadId = id;
      return { tree: treeSummaryOf(root) };
    }),
  ];
}
