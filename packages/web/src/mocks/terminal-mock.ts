import type { TerminalSendRequest, TerminalTab } from "@pi-canopy/shared/terminal/terminal-api";
import { terminalThreadId } from "@pi-canopy/shared/terminal/terminal-api";
import { mockError, mockRoute } from "./mock-route";
import { threadView } from "./thread-fixtures";

export type TerminalMockOptions = {
  /** Open Terminal tabs; each gets an empty transcript unless `threadViews` has one. */
  terminalTabs?: TerminalTab[];
};

export type TerminalMockState = {
  terminalTabs: TerminalTab[];
  /** Every valid `POST /api/terminal/:tabId/send`, in order. */
  terminalSends: (TerminalSendRequest & { tabId: string })[];
  /** Every valid `POST /api/terminal/:tabId/abort`, by tab id, in order. */
  terminalAborts: string[];
};

export function terminalMockState(options: TerminalMockOptions): TerminalMockState {
  return {
    terminalTabs: structuredClone(options.terminalTabs ?? []),
    terminalSends: [],
    terminalAborts: [],
  };
}

const NEW_TAB_TITLE = "New tab";
const MOCK_CWD = "/Users/you/code/project";

/** A tab as the server makes one; `n` keeps the id a valid UUID. */
export function mockTerminalTab(
  n: number,
  overrides: Partial<TerminalTab> & Pick<TerminalTab, "projectId">,
): TerminalTab {
  return {
    id: `tt_00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    cwd: MOCK_CWD,
    title: NEW_TAB_TITLE,
    status: "idle",
    createdAt: 1_700_000_000_000 + n,
    lastActiveAt: 1_700_000_000_000 + n,
    ...overrides,
  };
}

/** Gives each tab without a transcript an empty one, so the sync topic answers. */
export function seedTerminalViews(state: TerminalMockState, views: Record<string, unknown>): void {
  for (const tab of state.terminalTabs) {
    const id = terminalThreadId(tab.id);
    views[id] ??= threadView({ entries: [] });
  }
}

/**
 * The Terminal tab routes. A send streams the mock reply on the tab's `terminal:<id>` thread topic
 * through `reply`, the way the server streams pi's events.
 */
export function terminalHandlers({
  state,
  views,
  wait,
  reply,
}: {
  state: TerminalMockState;
  views: Record<string, unknown>;
  wait: () => Promise<void>;
  /** Streams the mock reply to the thread id's subscribers. */
  reply: (threadId: string, message: Pick<TerminalSendRequest, "text" | "images">) => void;
}) {
  const find = (tabId: string) => state.terminalTabs.find((tab) => tab.id === tabId);
  const missing = () => mockError({ status: 404, code: "not_found", message: "No such tab." });
  return [
    mockRoute("listTerminalTabs", async ({ params }) => {
      await wait();
      return { tabs: state.terminalTabs.filter((tab) => tab.projectId === params.id) };
    }),
    mockRoute("createTerminalTab", async ({ params }) => {
      await wait();
      const tab = mockTerminalTab(state.terminalTabs.length + 1, { projectId: params.id });
      state.terminalTabs.push(tab);
      views[terminalThreadId(tab.id)] = threadView({ entries: [] });
      return tab;
    }),
    mockRoute("sendTerminal", async ({ params, body }) => {
      await wait();
      const tab = find(params.tabId);
      if (tab === undefined) return missing();
      state.terminalSends.push({ ...body, tabId: tab.id });
      if (tab.title === NEW_TAB_TITLE) tab.title = body.text.trim().slice(0, 60) || NEW_TAB_TITLE;
      reply(terminalThreadId(tab.id), body);
      return { ok: true };
    }),
    mockRoute("abortTerminal", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      state.terminalAborts.push(params.tabId);
      return { ok: true };
    }),
    mockRoute("closeTerminalTab", async ({ params }) => {
      await wait();
      state.terminalTabs = state.terminalTabs.filter((tab) => tab.id !== params.tabId);
      return { ok: true };
    }),
  ];
}
