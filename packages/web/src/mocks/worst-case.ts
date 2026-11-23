import type { BranchDetails } from "@/features/threads";
import {
  defaultRunSettingsView,
  type ChatListItem,
  type RootSummary,
  type ThreadStatus,
} from "@pi-canopy/shared";
import type { MockForkGroup } from "./fork-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "./thread-fixtures";

/** The worst-case root: `/r/worst-case`, only with `?data=worst` (break-ui, slice E). */
export const WORST_CASE_ROOT_ID = "worst-case";

const HEAD_TITLE =
  "Migrate the authentication, session storage and websocket reconnect logic to the new Pi Durable conversation API without breaking existing paired devices";

const PNPM_PATH =
  "node_modules/.pnpm/@earendil-works+pi-durable@1.6.0_@types+node@24.3.0_typescript@5.9.3/node_modules/@earendil-works/pi-durable/dist/esm/conversation/fork-group-settlement.js";

/** Realistic titles first, so the visible rows carry the different failures. */
const TITLES: readonly string[] = [
  "Rework the session cookie rotation so a device paired on one host keeps working after the server restarts behind a reverse proxy",
  "J",
  "認証フローのリファクタリングとセッション管理の改善",
  "Łączenie gałęzi: zażółć gęślą jaźń w module synchronizacji",
  "🚀 Ship it",
  "Tiếng Việt: kiểm tra phông chữ có dấu ở dòng tiêu đề",
  "packages/server/src/features/context-economy/filters/tool-result-masking.ts",
];

const STATUSES: readonly ThreadStatus[] = [
  { kind: "needs_you", cause: "ask_user" },
  { kind: "done" },
  { kind: "failed", reason: "Provider returned 529 overloaded after 3 retries" },
  { kind: "queued", position: 128 },
  { kind: "building" },
  { kind: "discussing" },
  { kind: "waiting_on_sibling" },
  { kind: "dropped" },
];

const BRANCH_COUNT = 40;

/**
 * MOCK ONLY: one root whose head has a 40-branch fork group with long, one-letter, non-Latin and
 * emoji titles, long unbroken paths and a long summary. Loaded by `mocks/browser.ts` only when the
 * page URL has `?data=worst`.
 */
export function worstCase(now: number): {
  root: RootSummary;
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
  group: MockForkGroup;
  branchDetails: Record<string, BranchDetails>;
} {
  const rootId = WORST_CASE_ROOT_ID;
  const ids = Array.from({ length: BRANCH_COUNT }, (_, index) => `${rootId}-${index + 1}`);
  const threads: ChatListItem[] = [
    {
      id: rootId,
      rootId,
      parentId: null,
      kind: "head",
      title: HEAD_TITLE,
      mode: "discuss",
      lifecycle: "active",
      archived: false,
      messageCount: 2,
      status: { kind: "waiting", settled: 10, total: BRANCH_COUNT },
      dependsOn: [],
      pulledFrom: [],
      settings: defaultRunSettingsView(),
      lastActivityAt: now - 60_000,
    },
  ];
  const threadViews: Record<string, unknown> = {
    [rootId]: threadView({
      entries: [
        userEntry(
          1,
          `Split this into branches. The stack trace points at ${PNPM_PATH}:1287:31 and https://github.com/earendil-works/pi-durable/blob/9f8e7d6c5b4a39281706f5e4d3c2b1a0/src/conversation/fork-group-settlement.ts#L1287`,
        ),
        assistantEntry(
          2,
          assistantMessage({
            content: [{ type: "text", text: "Here are 40 branches, one per area." }],
          }),
        ),
      ],
    }),
  };
  const branchDetails: Record<string, BranchDetails> = {};
  ids.forEach((id, index) => {
    const title = TITLES[index] ?? `Branch ${index + 1}: check the ${index + 1}th module`;
    const status = STATUSES[index % STATUSES.length] ?? { kind: "idle" };
    threads.push({
      id,
      rootId,
      parentId: rootId,
      kind: index % 5 === 4 ? "side_quest" : "fork",
      title,
      mode: status.kind === "building" || status.kind === "queued" ? "build" : "discuss",
      lifecycle:
        status.kind === "done" ? "completed" : status.kind === "dropped" ? "dropped" : "active",
      archived: false,
      messageCount: 2,
      status,
      dependsOn: [],
      pulledFrom: [],
      settings: defaultRunSettingsView(),
      lastActivityAt: now - (index + 2) * 60_000,
    });
    threadViews[id] = threadView({
      entries: [
        userEntry(1, title),
        assistantEntry(2, assistantMessage({ content: [{ type: "text", text: "On it." }] })),
      ],
    });
    if (index === 0) {
      branchDetails[id] = {
        waitsOn: ids.slice(1, 13),
        touched: Array.from({ length: 27 }, (_, n) => `${PNPM_PATH.replace(".js", `-${n}.js`)}`),
        summary: `Rotated the cookie on every pairing. ${"The old token stays valid for one reconnect so a device mid-request does not drop. ".repeat(6)}See ${PNPM_PATH}.`,
      };
    } else if (index === 1) {
      branchDetails[id] = { touched: ["a"], summary: "Ok." };
    } else if (index === 2) {
      branchDetails[id] = {
        waitsOn: [ids[0] ?? ""],
        touched: ["packages/web/src/features/認証/セッション.ts"],
      };
    }
  });
  const root: RootSummary = {
    id: rootId,
    title: HEAD_TITLE,
    repo: {
      path: "/Users/aleksandra.wisniewska-kowalczyk/code/northwind-industries-holdings/pi-canopy",
      baseBranch: "feature/very-long-branch-name-for-the-session-rework",
      baseSha: "9f8e7d6",
    },
    baseShortSha: "9f8e7d6",
    createdAt: now - 2 * 60 * 60_000,
    lastActivityAt: now - 60_000,
    threadCount: threads.length,
    statusCounts: { waiting: 1, needs_you: 5, done: 5 },
  };
  return {
    root,
    threads,
    threadViews,
    group: {
      id: `g-${rootId}`,
      parentId: rootId,
      anchorEntryId: "2",
      state: "open",
      branchIds: ids,
    },
    branchDetails,
  };
}
