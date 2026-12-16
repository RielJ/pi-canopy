import type { ChatListItem } from "@pi-canopy/shared/api/views";
import type { ThreadOverview } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { mockContractRoute, mockError } from "./mock-route";

/**
 * `GET /threads/:id/overview` (chat side panel SP-5 to SP-8): numbers derived from the thread id, so
 * each mock thread shows the same panel on every load. A thread with no activity yet has none.
 */
export function threadStatsHandlers({
  threads,
  wait,
}: {
  threads: () => readonly ChatListItem[];
  wait: () => Promise<void>;
}) {
  return [
    mockContractRoute("overview", async ({ params }) => {
      await wait();
      const thread = threads().find((each) => each.id === params.id);
      if (thread === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      return mockThreadStats(thread);
    }),
  ];
}

function mockThreadStats(thread: Pick<ChatListItem, "id" | "lastActivityAt">): ThreadOverview {
  const n = [...thread.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const requests = 4 + (n % 30);
  const cacheRead = requests * 38_000;
  return {
    context: {
      tokens: 40_000 + ((n * 7919) % 120_000),
      model: "anthropic/claude-opus-5-5",
      window: 200_000,
      compactAt: 147_232,
    },
    usage: {
      requests,
      input: requests * 900,
      output: requests * 1_400,
      cacheRead,
      cacheWrite: requests * 4_000,
      cost: requests * 0.11,
    },
    toolCalls: [
      { name: "rg", count: 3 + (n % 15) },
      { name: "read", count: 2 + (n % 11) },
      { name: "edit", count: 1 + (n % 6) },
      { name: "run", count: n % 5 },
    ].filter((each) => each.count > 0),
    turns: 1 + (n % 6),
    workingMs: (2 + (n % 40)) * 60_000,
    lastRunAt: thread.lastActivityAt,
    owns: n % 2 === 0 ? ["packages/web/src/features/thread-panel/**"] : null,
    todos: [
      { content: "Add the stats route", status: "done" },
      { content: "Render the Overview sections", status: "done" },
      { content: "Wire the Files tab", status: "in_progress" },
      { content: "Run the panel tests", status: "pending" },
      { content: "Check it on mobile", status: "pending" },
    ],
    skills: {
      picked: [
        { name: "typescript-best-practices", bytes: 9_400, runFirst: false },
        ...(n % 3 === 0 ? [{ name: "tdd", bytes: 3_100, runFirst: true }] : []),
      ],
      read: n % 2 === 0 ? ["design"] : [],
      missing: n % 5 === 0 ? [{ name: "react-flow", reason: "missing" as const }] : [],
    },
    access:
      n % 2 === 0
        ? { kind: "shell", run: "build" }
        : {
            kind: "allowlist",
            repo: [{ name: "test", argv: ["pnpm", "test"], extraArgs: "append" }],
            saved: [["just", "check"]],
          },
  };
}
