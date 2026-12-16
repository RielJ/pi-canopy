// @ts-nocheck CP3a-2d: convert to contract rows
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
  type WireAssistantPart,
} from "./thread-fixtures";

/**
 * FR-30a in the dev mock: the archived "Old API reference draft" (`t-old`) with six tool calls in
 * a row (one activity row), a thinking block with a title and a duration, and a run of three calls
 * (individual blocks). `?activity=running` adds a run in flight with five more calls, so the
 * running count shows under its activity row.
 */
type Call = {
  name: string;
  args: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  details?: Record<string, unknown>;
};

const SEARCH: readonly Call[] = [
  { name: "find", args: { pattern: "packages/server/src/**/routes.ts" }, result: "9 files" },
  { name: "find", args: { pattern: "packages/shared/src/**/endpoints.ts" }, result: "1 file" },
  { name: "grep", args: { pattern: "apiRoutes\\.", path: "packages/web/src" }, result: "41 hits" },
  {
    name: "bash",
    args: { command: "rg -c 'app\\.(get|post|put|delete)' packages/server/src" },
    result: "packages/server/src/app/routes.ts:38",
  },
  {
    name: "read",
    args: { path: "packages/shared/src/features/api/endpoints.ts" },
    result: "export const apiRoutes = {…}",
  },
  {
    name: "read",
    args: { path: "packages/shared/src/features/api/views.ts" },
    result: "export type ThreadView = {…}",
  },
];

const EXAMPLE_PATCH = `--- docs/api.md
+++ docs/api.md
@@ -41,4 +41,6 @@
 ### POST /api/threads
-Body: { "title": string }
+Body:
+
+    { "title": string, "projectId": string }
 Returns the new thread.`;

const CHECK: readonly Call[] = [
  { name: "bash", args: { command: "pnpm --filter docs build" }, result: "built in 2.1s" },
  { name: "read", args: { path: "docs/api.md" }, result: "# API reference…" },
  {
    name: "bash",
    args: { command: "node scripts/check-examples.mjs" },
    result: "docs/api.md:42  POST /api/threads: body is missing projectId\n1 of 14 examples failed",
    isError: true,
    details: { exitCode: 1 },
  },
  {
    name: "edit",
    args: { path: "docs/api.md", edits: [{ oldText: "Body:", newText: "Body:" }] },
    result: "Edited docs/api.md",
    details: { patch: EXAMPLE_PATCH },
  },
  {
    name: "write",
    args: {
      path: "docs/examples/threads.json",
      content: '{\n  "title": "Docs",\n  "projectId": "p1"\n}\n',
    },
    result: "Wrote docs/examples/threads.json",
  },
  { name: "bash", args: { command: "node scripts/check-examples.mjs" }, result: "14 examples ok" },
];

const RUNNING: readonly Call[] = [
  { name: "grep", args: { pattern: "HTTPException", path: "packages/server/src" }, result: "23" },
  { name: "read", args: { path: "packages/server/src/app/errors.ts" }, result: "…" },
  { name: "read", args: { path: "packages/shared/src/features/api/errors.ts" }, result: "…" },
  { name: "read", args: { path: "docs/api.md", offset: 120, limit: 40 }, result: "…" },
  { name: "edit", args: { path: "docs/api.md", oldText: "## Errors", newText: "## Errors\n" } },
];

const ANSWER = `## Endpoints

38 routes in 9 files, all declared in \`apiRoutes\`. The reference groups them by feature: threads,
runs, files, plans and settings.

## Next

Each route gets one request and one response example.`;

/** Entries for one reply per call, each followed by its result when it has one. */
function calls(first: number, list: readonly Call[], prefix: string): unknown[] {
  let id = first;
  return list.flatMap((call, index) => {
    const callId = `${prefix}${index}`;
    const part: WireAssistantPart = {
      type: "toolCall",
      id: callId,
      name: call.name,
      arguments: call.args,
    };
    const entries: unknown[] = [assistantEntry(id++, assistantMessage({ content: [part] }))];
    if (call.result !== undefined) {
      entries.push(
        toolResultEntry(id++, {
          toolCallId: callId,
          toolName: call.name,
          text: call.result,
          isError: call.isError,
          details: call.details,
        }),
      );
    }
    return entries;
  });
}

const THINKING = `**Finding the route table**
The server registers its routes per feature; the shared package names each one in apiRoutes.
Search both, then read the endpoint list and the view types.`;

/** The wire message as pi-ai records it: `durationMs` is the whole response's time. */
const thinkingReply = {
  ...assistantMessage({
    content: [
      { type: "thinking", thinking: THINKING },
      { type: "text", text: "I'll find every route first." },
    ],
  }),
  durationMs: 8_200,
};

/** Wire `thread.value`s to merge over the sample transcripts in the dev mock. */
export function activityTranscripts(search: string): Record<string, unknown> {
  const running = new URLSearchParams(search).get("activity") === "running";
  const entries: unknown[] = [
    userEntry(1, "Draft the API reference from the server's routes."),
    assistantEntry(2, thinkingReply),
    ...calls(3, SEARCH, "s"),
    assistantEntry(20, assistantMessage({ content: [{ type: "text", text: ANSWER }] })),
    userEntry(21, "Check that the examples still parse."),
    ...calls(22, CHECK, "c"),
    assistantEntry(40, {
      ...assistantMessage({
        content: [
          {
            type: "text",
            text: "All 14 parse. One was missing `projectId`; I fixed it and added its JSON file.",
          },
        ],
      }),
      // 52 s after the question (entry 21), so the "Worked for" line has a time.
      timestamp: 1_700_000_052_021,
    }),
  ];
  if (running) {
    entries.push(userEntry(41, "Now add the error codes."), ...calls(42, RUNNING, "r"));
  }
  return {
    "t-old": threadView({
      entries,
      docs: running
        ? {
            "pi.live": {
              run: { taskId: "task-activity", inputs: [], turns: 1 },
              tools: [{ callId: "r4", name: "edit", status: "running", output: [] }],
            },
          }
        : {},
    }),
  };
}
