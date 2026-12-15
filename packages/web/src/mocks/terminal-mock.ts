import type { Card, CardAnswer } from "@pi-canopy/shared/engine/cards";
import type {
  TerminalCommand,
  TerminalHistoryEntry,
  TerminalModel,
  TerminalSendRequest,
  TerminalTab,
} from "@pi-canopy/shared/terminal/terminal-api";
import {
  TERMINAL_BUILTIN_COMMANDS,
  TERMINAL_CARDS_DOC,
  terminalThreadId,
} from "@pi-canopy/shared/terminal/terminal-api";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/run-settings";
import { mockError, mockRoute } from "./mock-route";
import { threadView } from "./thread-fixtures";

export type TerminalMockOptions = {
  /** Open Terminal tabs; each gets an empty transcript unless `threadViews` has one. */
  terminalTabs?: TerminalTab[];
  /** Open cards of the tabs; each shows in its tab's `canopy.cards` doc. */
  terminalCards?: Card[];
  /** The project's past sessions; History lists them for every project. */
  terminalHistory?: TerminalHistoryEntry[];
};

export type TerminalMockState = {
  terminalTabs: TerminalTab[];
  /** Every card, open or answered. */
  terminalCards: Card[];
  terminalHistory: TerminalHistoryEntry[];
  /** Every valid `POST /api/terminal/:tabId/send`, in order. */
  terminalSends: (TerminalSendRequest & { tabId: string })[];
  /** Every valid `POST /api/terminal/:tabId/abort`, by tab id, in order. */
  terminalAborts: string[];
  /** Every valid `POST /api/terminal/:tabId/compact`, by tab id, in order. */
  terminalCompacts: string[];
  /** Every valid `POST /api/cards/:cardId/answer`, in order. */
  cardAnswers: { cardId: number; answer: CardAnswer }[];
};

export function terminalMockState(options: TerminalMockOptions): TerminalMockState {
  return {
    terminalTabs: structuredClone(options.terminalTabs ?? []),
    terminalCards: structuredClone(options.terminalCards ?? []),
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
  { source: "extension", name: "plan", description: "Plan with four models" },
  { source: "prompt", name: "review", description: "Review the current diff" },
  { source: "skill", name: "skill:tdd", description: "Fix a bug test-first" },
];

export const MOCK_TERMINAL_MODELS: readonly TerminalModel[] = [
  {
    provider: "anthropic",
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    reasoning: true,
    thinkingLevels: ["off", "low", "medium", "high"],
  },
  {
    provider: "openai",
    id: "gpt-5.6",
    name: "GPT 5.6",
    reasoning: false,
    thinkingLevels: ["off"],
  },
];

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
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    thinking: "medium",
    createdAt: 1_700_000_000_000 + n,
    lastActiveAt: 1_700_000_000_000 + n,
    ...overrides,
  };
}

/** The open cards of a tab, as its view's `canopy.cards` doc. */
function cardsDoc(state: TerminalMockState, tabId: string) {
  return {
    cards: state.terminalCards.filter(
      (card) =>
        card.owner.type === "terminal" &&
        card.owner.tabId === tabId &&
        card.status.state === "open",
    ),
  };
}

function withCards(state: TerminalMockState, view: unknown, tabId: string): unknown {
  const base = typeof view === "object" && view !== null ? view : threadView({ entries: [] });
  const docs = "docs" in base && typeof base.docs === "object" ? base.docs : {};
  return { ...base, docs: { ...docs, [TERMINAL_CARDS_DOC]: cardsDoc(state, tabId) } };
}

/** Gives each tab a transcript (empty unless one is set) and its open cards. */
export function seedTerminalViews(state: TerminalMockState, views: Record<string, unknown>): void {
  for (const tab of state.terminalTabs) {
    const id = terminalThreadId(tab.id);
    views[id] = withCards(state, views[id], tab.id);
  }
}

/** The thinking level pi keeps when the model changes: the same one if it fits, else the top. */
function clampThinking(model: TerminalModel, level: ThinkingLevel | undefined): ThinkingLevel {
  if (level !== undefined && model.thinkingLevels.includes(level)) return level;
  return model.thinkingLevels.at(-1) ?? "off";
}

/**
 * The Terminal tab routes. A send streams the mock reply on the tab's `terminal:<id>` thread topic
 * through `reply`, the way the server streams pi's events. An answered card leaves its tab's view
 * through `push`.
 */
export function terminalHandlers({
  state,
  views,
  wait,
  reply,
  push,
}: {
  state: TerminalMockState;
  views: Record<string, unknown>;
  wait: () => Promise<void>;
  /** Streams the mock reply to the thread id's subscribers. */
  reply: (threadId: string, message: Pick<TerminalSendRequest, "text" | "images">) => void;
  /** Sends the thread id's current view to its subscribers. */
  push: (threadId: string) => void;
}) {
  const find = (tabId: string) => state.terminalTabs.find((tab) => tab.id === tabId);
  const missing = () => mockError({ status: 404, code: "not_found", message: "No such tab." });
  const modelOf = (ref: ModelRef) =>
    MOCK_TERMINAL_MODELS.find((model) => model.provider === ref.provider && model.id === ref.id);
  return [
    mockRoute("listTerminalTabs", async ({ params }) => {
      await wait();
      return { tabs: state.terminalTabs.filter((tab) => tab.projectId === params.id) };
    }),
    mockRoute("terminalHistory", async () => {
      await wait();
      return {
        entries: state.terminalHistory.map((entry) => {
          const tab = state.terminalTabs.find((open) => open.sessionFile === entry.file);
          return tab === undefined ? entry : { ...entry, openTabId: tab.id };
        }),
      };
    }),
    mockRoute("createTerminalTab", async ({ params, body }) => {
      await wait();
      const source = body.resumeFile;
      const entry = state.terminalHistory.find((past) => past.file === source);
      if (source !== undefined && entry === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such session." });
      }
      const open = body.fork ? undefined : state.terminalTabs.find((t) => t.sessionFile === source);
      if (source !== undefined && open !== undefined) return open;
      const n = state.terminalTabs.length + 1;
      const tab = mockTerminalTab(n, {
        projectId: params.id,
        ...(entry === undefined
          ? {}
          : {
              title: entry.name ?? entry.firstMessage.slice(0, 60),
              sessionFile: body.fork
                ? `${entry.file.replace(/\.jsonl$/, "")}-fork-${n}.jsonl`
                : entry.file,
            }),
        ...(entry?.busy === undefined || body.fork ? {} : { readOnly: { holder: entry.busy } }),
      });
      state.terminalTabs.push(tab);
      views[terminalThreadId(tab.id)] = withCards(state, undefined, tab.id);
      return tab;
    }),
    mockRoute("sendTerminal", async ({ params, body }) => {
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
    mockRoute("abortTerminal", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      state.terminalAborts.push(params.tabId);
      return { ok: true };
    }),
    mockRoute("compactTerminal", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      state.terminalCompacts.push(params.tabId);
      return { ok: true };
    }),
    mockRoute("terminalCommands", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      return { commands: [...MOCK_TERMINAL_COMMANDS, ...TERMINAL_BUILTIN_COMMANDS] };
    }),
    mockRoute("terminalModels", async ({ params }) => {
      await wait();
      if (find(params.tabId) === undefined) return missing();
      return { models: [...MOCK_TERMINAL_MODELS] };
    }),
    mockRoute("setTerminalModel", async ({ params, body }) => {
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
    mockRoute("setTerminalThinking", async ({ params, body }) => {
      await wait();
      const tab = find(params.tabId);
      if (tab === undefined) return missing();
      const model = tab.model === undefined ? undefined : modelOf(tab.model);
      tab.thinking = model === undefined ? body.level : clampThinking(model, body.level);
      return tab;
    }),
    mockRoute("closeTerminalTab", async ({ params }) => {
      await wait();
      state.terminalTabs = state.terminalTabs.filter((tab) => tab.id !== params.tabId);
      return { ok: true };
    }),
    mockRoute("listProjectCards", async ({ params }) => {
      await wait();
      return {
        cards: state.terminalCards.filter(
          (card) =>
            card.owner.type === "terminal" &&
            card.owner.projectId === params.id &&
            card.status.state === "open",
        ),
      };
    }),
    mockRoute("answerCard", async ({ params, body }) => {
      await wait();
      const index = state.terminalCards.findIndex((card) => card.id === params.cardId);
      const card = state.terminalCards[index];
      if (card === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such card." });
      }
      if (card.status.state === "withdrawn") {
        return mockError({ status: 409, code: "conflict", message: "The card was withdrawn." });
      }
      state.cardAnswers.push({ cardId: card.id, answer: body.answer });
      const answered: Card = {
        ...card,
        status: { state: "answered", answer: body.answer, answeredAt: Date.now() },
      };
      state.terminalCards[index] = answered;
      if (card.owner.type === "terminal") {
        const id = terminalThreadId(card.owner.tabId);
        views[id] = withCards(state, views[id], card.owner.tabId);
        push(id);
      }
      return { card: answered, deliveredLive: true };
    }),
  ];
}
