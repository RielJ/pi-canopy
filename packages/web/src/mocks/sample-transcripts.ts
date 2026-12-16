import type { JsonObject } from "@pi-canopy/shared/contract/json";
import type {
  AssistantPart,
  ToolCallView,
  ToolOutputTail,
} from "@pi-canopy/shared/contract/transcript/transcript-parts";
import type {
  NoticeRow,
  ReplyEnd,
  SynthesisRow,
  TranscriptRow,
} from "@pi-canopy/shared/contract/transcript/transcript-rows";
import {
  assistantRow,
  finishedCall,
  idleComposer,
  imagePart,
  liveRow,
  MOCK_USAGE,
  noticeRow,
  queuedRow,
  synthesisRow,
  textPart,
  thinkingPart,
  toolCall,
  userRow,
} from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";

/**
 * Sample transcripts for the dev mock (`just mock`), one per chat in `sampleData`. Between them they
 * show every row kind: markdown with headings, code, tables, nested lists and a blockquote
 * (`t-router`); Filed task lines for `file_task` (`t-router`); user and tool-result images (`t-build-list`, `t-msw`); shell calls that exit 0
 * and 1 (`t-auth`); a running call with trimmed output and queued inputs (`t-docs-build`); a
 * compaction and a reset (`root-canopy`, `t-theme`); an errored reply (`t-msw`); and a long chat
 * for scrolling.
 */

/** A 120×72 PNG wireframe of a chat list, base64. Visible, unlike the 1×1 test pixel. */
export const SKETCH_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAABICAIAAACyfKYoAAAAwUlEQVR42u3ZMQ5AMBiG4R7AMRjcyCEsNgcmEjODTjY70SblSd4TPEv75Q9tUytDAQFo0HoFOsYjQ6BBgwYN2mMIGrRAlwy9zFOi9n3TFWjQoEGDBg06J/Q49B8LNGjQoEGDBg0aNGiDxTIEDRo0aNDJodeuKijQoEGDBg0aNGjQoA0WyxA0aNCgQTtlPTxBgQYNGjRo0KBBgwZtsFiGoEGDBg36F78O0KBBgwYNGjRo0KANFoMFNGjQoEGDBg36Tid+XTAAO5ltbwAAAABJRU5ErkJggg==";

const IMAGE = { data: SKETCH_PNG, mimeType: "image/png" };

const text = textPart;
const call = (
  id: string,
  name: string,
  args: JsonObject,
  extra: Partial<Omit<ToolCallView, "type" | "id" | "name" | "args">> = {},
): ToolCallView => toolCall({ id, name, args, ...extra });

interface Writer {
  user(value: string, images?: readonly (typeof IMAGE)[]): void;
  assistant(parts: readonly AssistantPart[], extra?: { end?: ReplyEnd; error?: string }): void;
  /** The reply still streaming (the `live` row). */
  live(parts: readonly AssistantPart[]): void;
  /** A message waiting for the run to end (a `queued` row). */
  queued(mode: "followUp" | "steer", value: string): void;
  /** Joins a tool result into the call with `toolCallId`, in an assistant or the live row. */
  result(args: {
    toolCallId: string;
    text: string;
    images?: readonly (typeof IMAGE)[];
    isError?: boolean;
    exitCode?: number;
  }): void;
  /** A system notice: compaction, reset, a merge conflict. */
  notice(kind: NoticeRow["notice"], extra?: Partial<Pick<NoticeRow, "text" | "files">>): void;
  /** A fork's synthesis (`synthesis` row). */
  synthesis(input: Pick<SynthesisRow, "text" | "branches">): void;
}

/** `row` with `join` applied to the call `callId`, when it has one. */
function withCall(
  row: TranscriptRow,
  callId: string,
  join: (call: ToolCallView) => ToolCallView,
): TranscriptRow {
  if (row.kind !== "assistant" && row.kind !== "live") return row;
  return {
    ...row,
    parts: row.parts.map((part) =>
      part.type === "toolCall" && part.id === callId ? join(part) : part,
    ),
  };
}

/** A saved assistant row ends a turn when no assistant or live row follows it. */
function markTurnEnds(rows: readonly TranscriptRow[]): TranscriptRow[] {
  return rows.map((row, index) => {
    const next = rows[index + 1];
    if (row.kind !== "assistant" || next?.kind === "assistant" || next?.kind === "live") return row;
    return { ...row, turnEnd: true, usage: MOCK_USAGE };
  });
}

/** A thread's snapshot from `write`'s calls; `seq` counts up from 1 in call order. */
function transcript(
  write: (t: Writer) => void,
  options: { running?: boolean; toolOutput?: readonly ToolOutputTail[] } = {},
): ThreadView {
  let rows: TranscriptRow[] = [];
  const next = () => rows.length + 1;
  write({
    user: (value, images) => rows.push(userRow({ seq: next(), text: value, images })),
    assistant: (parts, extra) => rows.push(assistantRow({ seq: next(), parts, ...extra })),
    live: (parts) => rows.push(liveRow({ seq: next(), parts })),
    queued: (mode, value) => rows.push(queuedRow({ seq: next(), mode, text: value })),
    result: ({ toolCallId, images = [], ...result }) => {
      rows = rows.map((row) =>
        withCall(row, toolCallId, (part) =>
          finishedCall(part, { ...result, images: images.map(imagePart) }),
        ),
      );
    },
    notice: (kind, extra) => rows.push(noticeRow({ seq: next(), notice: kind, ...extra })),
    synthesis: (input) => rows.push(synthesisRow({ seq: next(), ...input })),
  });
  const running = options.running ?? false;
  return threadView({
    entries: markTurnEnds(rows),
    composer: idleComposer(running ? { running, busyOptions: ["steer", "followUp"] } : {}),
    ...(options.toolOutput === undefined ? {} : { toolOutput: options.toolOutput }),
  });
}

const ROUTER_ANSWER = `## Recommendation

Use **TanStack Router**. Typed params and search are the main win for the chat and graph routes.

> Both routers work with React 19. The gap is in types: TanStack infers them, React Router
> generates them in a build step.

## Comparison

| | TanStack Router | React Router 7 |
|---|---|---|
| Typed params | Yes, inferred | Via typegen |
| Search params | Validated with zod | Strings |
| Code splitting | \`lazyRouteComponent\` | \`lazy\` |
| Weekly downloads | 2.1M | 18M |

## Migration steps

1. Add \`@tanstack/react-router\`.
2. Move each page into a route file:
   - \`/chats\` lists the chats.
   - \`/t/$threadId\` opens one.
     - Its search params carry the open fork.
3. Replace \`useParams()\` with \`Route.useParams()\`.

### Route tree

\`\`\`ts
const threadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/t/$threadId",
  component: lazyRouteComponent(() => import("./thread-route"), "ThreadRoute"),
});
\`\`\`

## Risks

- File-based routing is optional; we keep code routes.
- Devtools add 40 kB, so load them only in dev.`;

const THEME_ANSWER = `## Tokens

The dark theme swaps the neutral scale and keeps one accent.

| Token | Light | Dark |
|---|---|---|
| \`--background\` | stone-50 | stone-950 |
| \`--foreground\` | stone-950 | stone-50 |
| \`--accent\` | orange-600 | orange-500 |

## Contrast

- Body text: 15.8:1 on dark.
- Muted text: 7.1:1, above AA.

## Code

\`\`\`css
.dark {
  --background: oklch(0.15 0.004 49);
  --foreground: oklch(0.98 0.001 106);
}
\`\`\``;

const TOPICS = [
  "the app shell layout",
  "the header on phones",
  "safe-area insets",
  "the chat list query",
  "status badges",
  "relative timestamps",
  "the empty state",
  "error boundaries",
  "the pairing flow",
  "cookie sessions",
  "the sync socket",
  "reconnect backoff",
  "transcript virtualization",
  "streamed markdown",
  "tool blocks",
  "usage lines",
  "the composer",
  "image attachments",
  "the outline",
  "the bundle size",
];

/** 20 exchanges (40 messages); every fourth answer has headings, so the outline is long too. */
function longChat() {
  return transcript((t) => {
    TOPICS.forEach((topic, i) => {
      if (i === 10) t.notice("compaction");
      t.user(`Step ${i + 1}: what's left for ${topic}?`);
      t.assistant([
        text(
          i % 4 === 0
            ? `## ${topic[0]?.toUpperCase()}${topic.slice(1)}\n\nTwo things remain.\n\n### Done\n\n- The happy path renders.\n\n### Left\n\n- Edge cases with long titles.\n- A test for the phone width.`
            : `For ${topic}, the main path works. I'd add one test for the empty case and one for a long value, then move on to the next step.`,
        ),
      ]);
    });
  });
}

/** The snapshot per sample chat id (see `sampleData`). */
export function sampleTranscripts(): Record<string, ThreadView> {
  return {
    "root-canopy": longChat(),
    "t-router": transcript((t) => {
      t.user("Should we use TanStack Router or React Router for the web app?");
      t.assistant([thinkingPart("Compare typing, splitting and size."), text(ROUTER_ANSWER)]);
      t.user("Go with TanStack. Anything to watch in tests?");
      t.assistant([
        text("Render through `createMemoryHistory` so each test picks its start path."),
      ]);
      // What the server submits when a fork group settles (lifecycle.ts `synthesisText`).
      t.synthesis({
        text: "Every branch of this fork has finished. Their results:",
        branches: [
          {
            threadId: "t-spike-react-router",
            title: "Spike: React Router data APIs",
            outcome: "done",
            summary:
              "Loaders work, but typed search params need a wrapper per route.\nSee the spike branch.",
          },
          {
            threadId: "t-spike-wouter",
            title: "Spike: Wouter",
            outcome: "dropped",
            summary: "Too small for nested layouts.",
          },
        ],
      });
      t.assistant([
        text(
          "Both spikes point to TanStack Router: React Router needs a wrapper per route for typed search params, and Wouter was dropped for nested layouts.",
        ),
      ]);
      // Tracker spec FR-A5: a filed task (task-1 in `sampleTasks`) and a duplicate draw as Filed lines.
      t.user("File the socket bug you hit while testing, so it does not get lost.");
      t.assistant([
        call("ft1", "file_task", {
          title: "Sync socket drops after the phone resumes from sleep",
          body: "Lock the phone for a minute, unlock it: the list stops updating until reload.",
          kind: "bug",
          tags: ["sync", "mobile"],
        }),
        call("ft2", "file_task", {
          title: "Offline banner while the socket reconnects",
          body: "Show that live updates paused.",
          kind: "feature",
        }),
      ]);
      t.result({
        toolCallId: "ft1",
        text: "Filed sync-socket-drops-on-resume.",
      });
      t.result({
        toolCallId: "ft2",
        text: "duplicate: offline-banner matches. Take or link it, or call again with distinct.",
      });
      t.assistant([text("Filed it. The offline banner was already on the Tracker.")]);
    }),
    "t-auth": transcript((t) => {
      t.user("Wire cookie sessions with better-auth one-time tokens.");
      t.assistant([
        text("I'll check the current auth config and the last change to it first."),
        call("c1", "read", { path: "packages/server/src/features/auth/auth.ts" }),
        call("c2", "run", { argv: ["git", "log", "--oneline", "-3", "--", "src/features/auth"] }),
        call("c3", "run", {
          argv: ["pnpm", "--filter", "@pi-canopy/server", "test", "--", "auth"],
        }),
      ]);
      t.result({
        toolCallId: "c1",
        text: "export const auth = betterAuth({\n  plugins: [oneTimeToken()],\n});",
      });
      t.result({
        toolCallId: "c2",
        text: "9f2c1ab feat(server): one-time token pairing\n41d07e3 feat(server): auth tables\n0c6a9d2 chore: scaffold server",
        exitCode: 0,
      });
      t.result({
        toolCallId: "c3",
        text: [
          " FAIL  src/features/auth/auth.test.ts > verify sets the session cookie",
          "AssertionError: expected undefined to be 'canopy.session'",
          "",
          "- Expected",
          "+ Received",
          "",
          '- "canopy.session"',
          "+ undefined",
          "",
          " ❯ src/features/auth/auth.test.ts:42:31",
          ...Array.from(
            { length: 24 },
            (_, i) => `     ${40 + i}|   step ${i + 1} of the pairing flow`,
          ),
          "",
          " Test Files  1 failed | 11 passed (12)",
          "      Tests  1 failed | 63 passed (64)",
        ].join("\n"),
        isError: true,
        exitCode: 1,
      });
      t.assistant([
        text("The cookie name isn't set, so the test fails."),
        call(
          "ask-cookie",
          "ask_user",
          {
            question:
              "Should the cookie be `canopy.session` (shared with the CLI) or a new `canopy.web` name?",
          },
          { status: "waiting" },
        ),
      ]);
    }),
    "t-build-list": transcript((t) => {
      t.user("Build the chat list to match this sketch.", [IMAGE]);
      t.assistant([text("Queued. I'll start once the router thread lands.")]);
      t.notice("merge_conflict", {
        text: "The build could not start: merging canopy/t-router into canopy/t-build-list conflicted.",
        files: [
          "packages/web/src/features/chat-list/chat-list-page.tsx",
          "packages/web/src/app/router.tsx",
          "README.md",
        ],
      });
    }),
    "t-theme": transcript((t) => {
      t.user("Propose dark theme tokens.");
      t.assistant([text(THEME_ANSWER)]);
      t.notice("reset");
      t.user("Looks good, ship it.");
      t.assistant([text("Done: tokens are in `index.css`.")]);
    }),
    "t-msw": transcript((t) => {
      t.user("Mock the API with msw and take a screenshot of the list.");
      t.assistant([call("s1", "screenshot", { url: "http://localhost:5173/chats" })]);
      t.result({
        toolCallId: "s1",
        text: "Captured 120×72.",
        images: [IMAGE],
      });
      t.assistant([], { end: "error", error: "Provider returned 529 overloaded" });
    }),
    "root-docs": transcript((t) => {
      t.user("The docs are out of date. Where do we start?");
      t.assistant([text("Start with the README quick start; the API reference can wait.")]);
    }),
    "t-docs-build": transcript(
      (t) => {
        t.user("Rewrite the README quick start.");
        t.live([
          text("I'll swap the start command, then build the docs site to check the links."),
          call(
            "e1",
            "edit",
            { path: "README.md", oldText: "npm start", newText: "just dev" },
            {
              patch: "--- a/README.md\n+++ b/README.md\n@@ -3 +3 @@\n-npm start\n+just dev\n",
              diffStat: { added: 1, removed: 1 },
            },
          ),
          call("e2", "bash", { command: "pnpm --filter docs build" }),
        ]);
        t.result({ toolCallId: "e1", text: "Replaced 1 block in README.md." });
        t.queued("steer", "Keep the old npm command in a note for one release.");
        t.queued("followUp", "Then add a short troubleshooting section.");
      },
      {
        running: true,
        toolOutput: [
          {
            callId: "e2",
            droppedLines: 182,
            text: [
              "vite v7.1.3 building for production...",
              "✓ 214 modules transformed.",
              "dist/index.html                  0.46 kB │ gzip:  0.30 kB",
              "dist/assets/index-Bq3x.css      18.20 kB │ gzip:  4.41 kB",
              "dist/assets/index-D9f1.js      402.77 kB │ gzip: 128.06 kB",
              "checking links in 38 pages…",
            ].join("\n"),
          },
        ],
      },
    ),
    "t-old": transcript((t) => {
      t.user("Draft the API reference.");
      t.assistant([text("Drafted. It will move once the endpoints settle.")]);
    }),
  };
}
