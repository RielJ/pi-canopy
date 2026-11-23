import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
  type WireAssistantPart,
} from "./thread-fixtures";

/**
 * Sample transcripts for the dev mock (`just mock`), one per chat in `sampleData`. Between them they
 * show every row kind: markdown with headings, code, tables and lists; user and tool-result images;
 * tool calls that pass and fail; an errored reply; and a long chat for scrolling.
 */

/** A 120×72 PNG wireframe of a chat list, base64. Visible, unlike the 1×1 test pixel. */
export const SKETCH_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAABICAIAAACyfKYoAAAAwUlEQVR42u3ZMQ5AMBiG4R7AMRjcyCEsNgcmEjODTjY70SblSd4TPEv75Q9tUytDAQFo0HoFOsYjQ6BBgwYN2mMIGrRAlwy9zFOi9n3TFWjQoEGDBg06J/Q49B8LNGjQoEGDBg0aNGiDxTIEDRo0aNDJodeuKijQoEGDBg0aNGjQoA0WyxA0aNCgQTtlPTxBgQYNGjRo0KBBgwZtsFiGoEGDBg36F78O0KBBgwYNGjRo0KANFoMFNGjQoEGDBg36Tid+XTAAO5ltbwAAAABJRU5ErkJggg==";

const USAGE = { input: 1840, output: 412, cacheRead: 12_288, totalTokens: 14_540 };
const IMAGE = { data: SKETCH_PNG, mimeType: "image/png" };

const text = (value: string): WireAssistantPart => ({ type: "text", text: value });
const call = (id: string, name: string, args: Record<string, unknown>): WireAssistantPart => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

interface Writer {
  user(value: string, images?: readonly (typeof IMAGE)[]): void;
  assistant(
    content: readonly WireAssistantPart[],
    extra?: { stopReason?: string; errorMessage?: string },
  ): void;
  result(args: Parameters<typeof toolResultEntry>[1]): void;
}

/** A thread value from `write`'s calls; entry ids count up from 1 in call order. */
function transcript(write: (t: Writer) => void) {
  const entries: unknown[] = [];
  const next = () => entries.length + 1;
  write({
    user: (value, images) => entries.push(userEntry(next(), value, images)),
    assistant: (content, extra) =>
      entries.push(assistantEntry(next(), assistantMessage({ content, usage: USAGE, ...extra }))),
    result: (args) => entries.push(toolResultEntry(next(), args)),
  });
  return threadView({ entries });
}

const ROUTER_ANSWER = `## Recommendation

Use **TanStack Router**. Typed params and search are the main win for the chat and graph routes.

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

/** Wire `thread.value` per sample chat id (see `sampleData`). */
export function sampleTranscripts(): Record<string, unknown> {
  return {
    "root-canopy": longChat(),
    "t-router": transcript((t) => {
      t.user("Should we use TanStack Router or React Router for the web app?");
      t.assistant([
        { type: "thinking", thinking: "Compare typing, splitting and size." },
        text(ROUTER_ANSWER),
      ]);
      t.user("Go with TanStack. Anything to watch in tests?");
      t.assistant([
        text("Render through `createMemoryHistory` so each test picks its start path."),
      ]);
    }),
    "t-auth": transcript((t) => {
      t.user("Wire cookie sessions with better-auth one-time tokens.");
      t.assistant([
        text("I'll check the current auth config first."),
        call("c1", "read", { path: "packages/server/src/features/auth/auth.ts" }),
        call("c2", "bash", { command: "npm test -w @pi-canopy/server -- auth" }),
      ]);
      t.result({
        toolCallId: "c1",
        toolName: "read",
        text: "export const auth = betterAuth({\n  plugins: [oneTimeToken()],\n});",
      });
      t.result({
        toolCallId: "c2",
        toolName: "bash",
        text: 'FAIL src/features/auth/auth.test.ts\n  × verify sets the session cookie\n    Expected: "canopy.session"\n    Received: undefined',
        isError: true,
      });
      t.assistant([
        text(
          "The cookie name isn't set, so the test fails. Should the cookie be `canopy.session` (shared with the CLI) or a new `canopy.web` name?",
        ),
      ]);
    }),
    "t-build-list": transcript((t) => {
      t.user("Build the chat list to match this sketch.", [IMAGE]);
      t.assistant([text("Queued. I'll start once the router thread lands.")]);
    }),
    "t-theme": transcript((t) => {
      t.user("Propose dark theme tokens.");
      t.assistant([text(THEME_ANSWER)]);
      t.user("Looks good, ship it.");
      t.assistant([text("Done: tokens are in `index.css`.")]);
    }),
    "t-msw": transcript((t) => {
      t.user("Mock the API with msw and take a screenshot of the list.");
      t.assistant([call("s1", "screenshot", { url: "http://localhost:5173/chats" })]);
      t.result({
        toolCallId: "s1",
        toolName: "screenshot",
        text: "Captured 120×72.",
        images: [IMAGE],
      });
      t.assistant([], { stopReason: "error", errorMessage: "Provider returned 529 overloaded" });
    }),
    "root-docs": transcript((t) => {
      t.user("The docs are out of date. Where do we start?");
      t.assistant([text("Start with the README quick start; the API reference can wait.")]);
    }),
    "t-docs-build": transcript((t) => {
      t.user("Rewrite the README quick start.");
      t.assistant([
        call("e1", "edit", { path: "README.md", oldText: "npm start", newText: "just dev" }),
      ]);
      t.result({ toolCallId: "e1", toolName: "edit", text: "Replaced 1 block in README.md." });
    }),
    "t-old": transcript((t) => {
      t.user("Draft the API reference.");
      t.assistant([text("Drafted. It will move once the endpoints settle.")]);
    }),
  };
}
