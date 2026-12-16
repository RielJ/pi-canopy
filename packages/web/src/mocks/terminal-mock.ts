import type { CardAnswer } from "@pi-canopy/shared/contract/cards/cards";
import type { ModelOption } from "@pi-canopy/shared/contract/settings/models";
import type { ThreadCardsMessage } from "@pi-canopy/shared/contract/sync/sync";
import type {
  TerminalCommand,
  TerminalSendRequest,
} from "@pi-canopy/shared/contract/terminal/terminal-requests";
import {
  terminalThreadId,
  type TerminalHistoryEntry,
  type TerminalTab,
} from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { TERMINAL_BUILTIN_COMMANDS } from "@pi-canopy/shared/contract/terminal/terminal-requests";
import type { ModelRef } from "@pi-canopy/shared/contract/threads/thread-requests";
import { mockContractRoute, mockError } from "./mock-route";
import { threadView, type ThreadView } from "./thread-fixtures";

export type TerminalMockOptions = {
  /** Open Terminal tabs; each gets an empty transcript unless `threadViews` has one. */
  terminalTabs?: TerminalTab[];
  /** The project's past sessions; History lists them for every project. */
  terminalHistory?: TerminalHistoryEntry[];
};

export type TerminalMockState = {
  terminalTabs: TerminalTab[];
  terminalHistory: TerminalHistoryEntry[];
  /** Every valid `POST /api/terminal/:tabId/send`, in order. */
  terminalSends: (TerminalSendRequest & { tabId: string })[];
  /** Every valid `POST /api/terminal/:tabId/abort`, by tab id, in order. */
  terminalAborts: string[];
  /** Every valid `POST /api/terminal/:tabId/compact`, by tab id, in order. */
  terminalCompacts: string[];
  /** Every valid `POST /api/cards/:cardId/answer`, in order. The id is the card's own. */
  cardAnswers: { cardId: string; answer: CardAnswer }[];
};

export function terminalMockState(options: TerminalMockOptions): TerminalMockState {
  return {
    terminalTabs: structuredClone(options.terminalTabs ?? []),
    terminalHistory: structuredClone(options.terminalHistory ?? []),
    terminalSends: [],
    terminalAborts: [],
    terminalCompacts: [],
    cardAnswers: [],
  };
}

const NEW_TAB_TITLE = "New tab";
const MOCK_CWD = "/Users/you/code/project";

/** pi's `get_commands` for a mock session: one of each source. */
export const MOCK_TERMINAL_COMMANDS: readonly TerminalCommand[] = [
  { source: "harness", name: "plan", description: "Plan with four models" },
  { source: "prompt", name: "review", description: "Review the current diff" },
  { source: "skill", name: "skill:tdd", description: "Fix a bug test-first" },
];

/** A tab as the server makes one. The id is opaque; `n` keeps it unique. */
export function mockTerminalTab(
  n: number,
  overrides: Partial<TerminalTab> & Pick<TerminalTab, "projectId">,
): TerminalTab {
  return {
    id: `tab-${n}`,
    harness: "pi",
    cwd: MOCK_CWD,
    title: NEW_TAB_TITLE,
    status: "idle",
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    thinking: "medium",
    createdAt: 1_700_000_000_000 + n,
    lastActiveAt: 1_700_000_000_000 + n,
    ...overrides,
  };
}

/** Gives each tab a transcript (empty unless one is set). */
export function seedTerminalViews(
  state: TerminalMockState,
  views: Record<string, ThreadView>,
): void {
  for (const tab of state.terminalTabs) {
    const id = terminalThreadId(tab.id);
    views[id] ??= threadView({ entries: [] });
  }
}

/** The thinking level pi keeps when the model changes: the same one if it fits, else the top. */
function clampThinking(model: ModelOption, level: string | undefined): string {
  if (level !== undefined && model.thinkingLevels.includes(level)) return level;
  return model.thinkingLevels.at(-1) ?? "off";
}

/**
 * The Terminal tab routes. A send streams the mock reply on the tab's `terminal:<id>` thread topic
 * through `reply`, the way the server streams pi's events.
 */
export function terminalHandlers({
  models,
  state,
  views,
  wait,
  reply,
  pushCards,
}: {
  /** The harness's model list (`GET /models`), so a tab picks from what the picker shows. */
  models: () => readonly ModelOption[];
  state: TerminalMockState;
  views: Record<string, ThreadView>;
  wait: () => Promise<void>;
  /** Streams the mock reply to the thread id's subscribers. */
  reply: (threadId: string, message: Pick<TerminalSendRequest, "text" | "images">) => void;
  /** Sends a `thread.cards` to the thread's subscribers. */
  pushCards: (message: ThreadCardsMessage) => void;
}) {
  const find = (tabId: string) => state.terminalTabs.find((tab) => tab.id === tabId);
  const missing = () => mockError({ status: 404, code: "not_found", message: "No such tab." });
  const modelOf = (ref: ModelRef) =>
    models().find((model) => model.provider === ref.provider && model.id === ref.id);
  return [
    mockContractRoute("listTerminalTabs", async ({ params }) => {
      await wait();
      return { tabs: state.terminalTabs.filter((tab) => tab.projectId === params.id) };
    }),
    mockContractRoute("terminalHistory", async () => {
      await wait();
      return {
        entries: state.terminalHistory.map((entry) => {
          const tab = state.terminalTabs.find((open) => open.resumeId === entry.resumeId);
          return tab === undefined ? entry : { ...entry, openTabId: tab.id };
        }),
      };
    }),
    mockContractRoute("createTerminalTab", async ({ params, body }) => {
      await wait();
      const source = body.resumeId;
      const entry = state.terminalHistory.find((past) => past.resumeId === source);
      if (source !== undefined && entry === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such session." });
      }
      const open = body.fork ? undefined : state.terminalTabs.find((t) => t.resumeId === source);
      if (source !== undefined && open !== undefined) return open;
      const n = state.terminalTabs.length + 1;
      const tab = mockTerminalTab(n, {
        projectId: params.id,
        ...(entry === undefined
          ? {}
          : {
              title: entry.name ?? entry.firstMessage.slice(0, 60),
              resumeId: body.fork ? `${entry.resumeId}-fork-${n}` : entry.resumeId,
            }),
        ...(entry?.busy === undefined || body.fork ? {} : { readOnly: { holder: entry.busy } }),
      });
      state.terminalTabs.push(tab);
      views[terminalThreadId(tab.id)] = threadView({ entries: [] });
      return tab;
    }),
    mockContractRoute("sendTerminal", async ({ params, body }) => {
      await wait();
      const tab = find(params.tabId);
      if (tab === undefined) return missing();
      if (tab.readOnly !== undefined) {
        return mockError({ status: 409, code: "conflict", message: "The tab is read-only." });
      }
      state.terminalSends.push({ ...body, tabId: tab.id });
      if (tab.title === NEW_TAB_TITLE) tab.title = body.text.trim().slice(0, 60) || NEW_TAB_TITLE;
      reply(terminalThreadId(tab.id), body);
      return { ok: true };
    }),
    mockContractRoute("abortTerminal", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      state.terminalAborts.push(params.tabId);
      return { ok: true };
    }),
    mockContractRoute("compactTerminal", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      state.terminalCompacts.push(params.tabId);
      return { ok: true };
    }),
    mockContractRoute("terminalCommands", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      return { commands: [...MOCK_TERMINAL_COMMANDS, ...TERMINAL_BUILTIN_COMMANDS] };
    }),
    mockContractRoute("setTerminalModel", async ({ params, body }) => {
      await wait();
      const tab = find(params.tabId);
      if (tab === undefined) return missing();
      const model = modelOf(body.model);
      if (model === undefined) {
        return mockError({ status: 400, code: "bad_request", message: "No such model." });
      }
      tab.model = body.model;
      tab.thinking = clampThinking(model, tab.thinking);
      return tab;
    }),
    mockContractRoute("setTerminalThinking", async ({ params, body }) => {
      await wait();
      const tab = find(params.tabId);
      if (tab === undefined) return missing();
      const model = tab.model === undefined ? undefined : modelOf(tab.model);
      tab.thinking = model === undefined ? body.level : clampThinking(model, body.level);
      return tab;
    }),
    mockContractRoute("closeTerminalTab", async ({ params }) => {
      await wait();
      state.terminalTabs = state.terminalTabs.filter((tab) => tab.id !== params.tabId);
      return { ok: true };
    }),
    // A card is open while a thread view (`threadView({ cards })`) carries it; answering drops it.
    mockContractRoute("answerCard", async ({ params, body }) => {
      await wait();
      const found = Object.entries(views).flatMap(([threadId, view]) =>
        view.cards.flatMap((card) =>
          (card.kind === "prompt" || card.kind === "approval") && card.id === params.cardId
            ? [{ threadId, view, card }]
            : [],
        ),
      )[0];
      if (found === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such card." });
      }
      const { threadId, view, card } = found;
      state.cardAnswers.push({ cardId: params.cardId, answer: body.answer });
      views[threadId] = { ...view, cards: view.cards.filter((open) => open.key !== card.key) };
      pushCards({ type: "thread.cards", id: threadId, upsert: [], remove: [card.key] });
      return { answer: body.answer, delivery: "now" };
    }),
  ];
}
