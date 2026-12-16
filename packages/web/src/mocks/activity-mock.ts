import type { JsonObject } from "@pi-canopy/shared/contract/json";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import {
  assistantRow,
  finishedCall,
  idleComposer,
  MOCK_EPOCH,
  textPart,
  thinkingPart,
  toolCall,
  userRow,
} from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";

/**
 * FR-30a in the dev mock: the archived "Old API reference draft" (`t-old`) with six tool calls in
 * a row (one activity row), a thinking block with a title and a duration, and a run of three calls
 * (individual blocks). `?activity=running` adds a run in flight with five more calls, so the
 * running count shows under its activity row.
 */
type Call = {
  name: string;
  args: JsonObject;
  result?: string;
  isError?: boolean;
  exitCode?: number;
  patch?: string;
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
    exitCode: 1,
  },
  {
    name: "edit",
    args: { path: "docs/api.md", edits: [{ oldText: "Body:", newText: "Body:" }] },
    result: "Edited docs/api.md",
    patch: EXAMPLE_PATCH,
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

/** One reply per call, `seq` counting up from `first`; a call with a result is finished. */
function calls(first: number, list: readonly Call[], prefix: string): TranscriptRow[] {
  return list.map((call, index) => {
    const started = toolCall({
      id: `${prefix}${index}`,
      name: call.name,
      args: call.args,
      ...(call.patch === undefined ? {} : { patch: call.patch }),
    });
    const part =
      call.result === undefined
        ? started
        : finishedCall(started, {
            text: call.result,
            ...(call.isError === undefined ? {} : { isError: call.isError }),
            ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
          });
    return assistantRow({ seq: first + index, parts: [part] });
  });
}

const THINKING = `**Finding the route table**
The server registers its routes per feature; the shared package names each one in apiRoutes.
Search both, then read the endpoint list and the view types.`;

/** `thread.snapshot` bodies to merge over the sample transcripts in the dev mock. */
export function activityTranscripts(search: string): Record<string, ThreadView> {
  const running = new URLSearchParams(search).get("activity") === "running";
  const entries: TranscriptRow[] = [
    userRow({ seq: 1, text: "Draft the API reference from the server's routes." }),
    {
      ...assistantRow({
        seq: 2,
        parts: [thinkingPart(THINKING), textPart("I'll find every route first.")],
      }),
      // The whole response took 8.2 s.
      durationMs: 8_200,
    },
    ...calls(3, SEARCH, "s"),
    assistantRow({ seq: 20, parts: [textPart(ANSWER)], turnEnd: true }),
    userRow({ seq: 21, text: "Check that the examples still parse." }),
    ...calls(22, CHECK, "c"),
    {
      ...assistantRow({
        seq: 40,
        parts: [
          textPart(
            "All 14 parse. One was missing `projectId`; I fixed it and added its JSON file.",
          ),
        ],
        turnEnd: true,
      }),
      // 52 s after the question (row 21), so the "Worked for" line has a time.
      at: MOCK_EPOCH + 21 + 52_000,
    },
  ];
  if (running) {
    entries.push(
      userRow({ seq: 41, text: "Now add the error codes." }),
      ...calls(42, RUNNING, "r"),
    );
  }
  return {
    "t-old": threadView({
      entries,
      ...(running
        ? {
            composer: idleComposer({ running: true, busyOptions: ["steer", "followUp"] }),
            // The last call (`r4`, the edit) has no result yet.
            toolOutput: [{ callId: "r4", text: "", droppedLines: 0 }],
          }
        : {}),
    }),
  };
}
