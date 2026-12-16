import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import type { ThreadStatus } from "@pi-canopy/shared/contract/threads/thread-fields";
import type { MockForkGroup } from "./fork-mock";
import { assistantRow, textPart, userRow } from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";

/** The worst-case root: `/r/worst-case`, only with `?data=worst` (break-ui, slice E). */
export const WORST_CASE_ROOT_ID = "worst-case";

const HEAD_TITLE =
  "Migrate the authentication, session storage and websocket reconnect logic to the new Pi Durable conversation API without breaking existing paired devices";

const PNPM_PATH =
  "node_modules/.pnpm/@acme-labs+conversation-store@1.6.0_@types+node@24.3.0_typescript@5.9.3/node_modules/@acme-labs/conversation-store/dist/esm/conversation/fork-group-settlement.js";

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
  threadViews: Record<string, ThreadView>;
  group: MockForkGroup;
  summaries: Record<string, string>;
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
  const threadViews: Record<string, ThreadView> = {
    [rootId]: threadView({
      entries: [
        userRow({
          seq: 1,
          text: `Split this into branches. The stack trace points at ${PNPM_PATH}:1287:31 and https://github.com/earendil-works/pi-durable/blob/9f8e7d6c5b4a39281706f5e4d3c2b1a0/src/conversation/fork-group-settlement.ts#L1287`,
        }),
        assistantRow({
          seq: 2,
          parts: [textPart("Here are 40 branches, one per area.")],
          turnEnd: true,
        }),
      ],
    }),
  };
  const summaries: Record<string, string> = {};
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
      // The first waits on twelve siblings; the third on the first.
      dependsOn: index === 0 ? ids.slice(1, 13) : index === 2 ? ids.slice(0, 1) : [],
      pulledFrom: [],
      settings: defaultRunSettingsView(),
      lastActivityAt: now - (index + 2) * 60_000,
    });
    threadViews[id] = threadView({
      entries: [
        userRow({ seq: 1, text: title }),
        assistantRow({ seq: 2, parts: [textPart("On it.")], turnEnd: true }),
      ],
    });
    // The first two Done branches (every 8th from the second): a long summary and a short one.
    if (index === 1) {
      summaries[id] =
        `Rotated the cookie on every pairing. ${"The old token stays valid for one reconnect so a device mid-request does not drop. ".repeat(6)}See ${PNPM_PATH}.`;
    } else if (index === 9) {
      summaries[id] = "Ok.";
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
      anchorKey: "a2",
      state: "open",
      branchIds: ids,
    },
    summaries,
  };
}
