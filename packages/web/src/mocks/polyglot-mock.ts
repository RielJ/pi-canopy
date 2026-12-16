import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import type { JsonObject } from "@pi-canopy/shared/contract/json";
import type { AssistantPart } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { assistantRow, finishedCall, MOCK_USAGE, textPart, toolCall, userRow } from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";
// Large samples live as plain text files so their code needs no escaping here.
import BIG_GO from "./big-files/cache.go.txt?raw";
import BIG_PY from "./big-files/pipeline.py.txt?raw";
import BIG_TS from "./big-files/scheduler.ts.txt?raw";

const BIG_PATHS = {
  ts: "examples/big/scheduler.ts",
  py: "examples/big/pipeline.py",
  go: "examples/big/cache/cache.go",
} as const;

/** The polyglot root: `/r/polyglot`, one chat that edits TypeScript, Python and Go files. */
export const POLYGLOT_ROOT_ID = "polyglot";

const PY_RETRY = `"""Retry a flaky call with exponential backoff and jitter."""

from __future__ import annotations

import asyncio
import random
from dataclasses import dataclass
from typing import Awaitable, Callable, TypeVar

T = TypeVar("T")


@dataclass(frozen=True)
class Backoff:
    base: float = 0.2
    factor: float = 2.0
    cap: float = 5.0
    attempts: int = 5

    def delay(self, attempt: int) -> float:
        raw = min(self.cap, self.base * self.factor**attempt)
        return raw * random.uniform(0.5, 1.0)


class RetryError(Exception):
    def __init__(self, attempts: int, last: BaseException) -> None:
        super().__init__(f"gave up after {attempts} attempts: {last!r}")
        self.last = last


async def retry(fn: Callable[[], Awaitable[T]], policy: Backoff = Backoff()) -> T:
    last: BaseException | None = None
    for attempt in range(policy.attempts):
        try:
            return await fn()
        except (TimeoutError, ConnectionError) as err:  # transient only
            last = err
            await asyncio.sleep(policy.delay(attempt))
    assert last is not None
    raise RetryError(policy.attempts, last)


if __name__ == "__main__":
    calls = 0

    async def flaky() -> str:
        global calls
        calls += 1
        if calls < 3:
            raise ConnectionError("reset by peer")
        return "ok"

    print(asyncio.run(retry(flaky)))  # ok, on the third call
`;

const GO_RETRY = `// Package retry runs a flaky call with exponential backoff and jitter.
package retry

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"
)

// Backoff describes how long to wait between attempts.
type Backoff struct {
	Base     time.Duration
	Factor   float64
	Cap      time.Duration
	Attempts int
}

var Default = Backoff{Base: 200 * time.Millisecond, Factor: 2, Cap: 5 * time.Second, Attempts: 5}

// ErrPermanent wraps an error that must not be retried.
var ErrPermanent = errors.New("permanent")

func (b Backoff) delay(attempt int) time.Duration {
	raw := float64(b.Base)
	for range attempt {
		raw *= b.Factor
	}
	raw = min(raw, float64(b.Cap))
	return time.Duration(raw * (0.5 + rand.Float64()/2))
}

// Do calls fn until it succeeds, returns a permanent error, or runs out of attempts.
func Do[T any](ctx context.Context, b Backoff, fn func(context.Context) (T, error)) (T, error) {
	var zero T
	var last error
	for attempt := 0; attempt < b.Attempts; attempt++ {
		v, err := fn(ctx)
		if err == nil {
			return v, nil
		}
		if errors.Is(err, ErrPermanent) {
			return zero, err
		}
		last = err
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(b.delay(attempt)):
		}
	}
	return zero, fmt.Errorf("gave up after %d attempts: %w", b.Attempts, last)
}
`;

const TS_RETRY = `/** Retry a flaky call with exponential backoff and jitter (port of retry.py and retry.go). */

export interface Backoff {
  readonly base: number;
  readonly factor: number;
  readonly cap: number;
  readonly attempts: number;
}

export const DEFAULT_BACKOFF = { base: 200, factor: 2, cap: 5_000, attempts: 5 } satisfies Backoff;

export class RetryError extends Error {
  constructor(
    readonly attempts: number,
    readonly last: unknown,
  ) {
    super(\`gave up after \${attempts} attempts\`, { cause: last });
  }
}

/** Thrown by \`fn\` to stop at once, like Go's \`ErrPermanent\`. */
export class PermanentError extends Error {}

function delay(policy: Backoff, attempt: number): number {
  const raw = Math.min(policy.cap, policy.base * policy.factor ** attempt);
  return raw * (0.5 + Math.random() / 2);
}

export async function retry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  { policy = DEFAULT_BACKOFF, signal = new AbortController().signal } = {},
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < policy.attempts; attempt++) {
    try {
      return await fn(signal);
    } catch (error) {
      if (error instanceof PermanentError) throw error;
      last = error;
      await new Promise((resolve) => setTimeout(resolve, delay(policy, attempt)));
      signal.throwIfAborted();
    }
  }
  throw new RetryError(policy.attempts, last);
}
`;

const TS_MAIN_BEFORE = `import { fetchJson } from "./http";

export async function loadUser(id: string) {
  return fetchJson(\`/api/users/\${id}\`);
}
`;

const TS_MAIN_AFTER = `import { fetchJson } from "./http";
import { retry } from "./retry";

export async function loadUser(id: string, signal?: AbortSignal) {
  return retry((s) => fetchJson(\`/api/users/\${id}\`, { signal: s }), { signal });
}
`;

/** The mock repo files this chat names, merged into the file viewer's `FILES`. */
export const POLYGLOT_FILES: Record<string, string> = {
  "examples/python/retry.py": PY_RETRY,
  "examples/go/retry/retry.go": GO_RETRY,
  "examples/ts/retry.ts": TS_RETRY,
  "examples/ts/main.ts": TS_MAIN_AFTER,
  [BIG_PATHS.ts]: BIG_TS,
  [BIG_PATHS.py]: BIG_PY,
  [BIG_PATHS.go]: BIG_GO,
};

const BIG_ANSWER = `Three larger samples, each written to use as much of its language as it can:

| File | Lines | What's inside |
|---|---|---|
| \`${BIG_PATHS.ts}\` | ${BIG_TS.split("\n").length} | Generics, conditional and mapped types, template literal types, overloads, a decorator, private \`#fields\`, an async generator, regexes, a tagged template |
| \`${BIG_PATHS.py}\` | ${BIG_PY.split("\n").length} | PEP 695 generics, \`match\` with mapping patterns, dataclasses, protocols, async generators, a \`ParamSpec\` decorator, \`TaskGroup\`, f-string format specs |
| \`${BIG_PATHS.go}\` | ${BIG_GO.split("\n").length} | Generic types with constraints, struct tags, embedding, goroutines, \`select\`, \`iter.Seq2\`, \`sync/atomic\`, \`errors.Join\`, raw strings |

Click a path to open the whole file in the viewer. The \`read\` calls above hold the same text.

The heart of each one:

\`\`\`ts
${excerpt(BIG_TS, "export class PriorityQueue", "  get size()")}\`\`\`

\`\`\`python
${excerpt(BIG_PY, "async def parse(", "async def enrich(")}\`\`\`

\`\`\`go
${excerpt(BIG_GO, "// Get returns", "func (c *Cache[K, V]) peek")}\`\`\``;

/** The lines of `source` from the one starting with `from` up to (not including) `until`. */
function excerpt(source: string, from: string, until: string): string {
  const start = source.indexOf(from);
  if (start === -1) return "";
  const end = source.indexOf(until, start);
  const stop = end === -1 ? source.length : end;
  return source.slice(start, stop).trimEnd() + "\n";
}

const ANSWER = `Ported. \`examples/ts/retry.ts\` follows the Go version's shape: a permanent error stops at once, and an \`AbortSignal\` stands in for \`context.Context\`.

## Side by side

The backoff delay in each language:

\`\`\`python
def delay(self, attempt: int) -> float:
    raw = min(self.cap, self.base * self.factor**attempt)
    return raw * random.uniform(0.5, 1.0)
\`\`\`

\`\`\`go
func (b Backoff) delay(attempt int) time.Duration {
	raw := float64(b.Base)
	for range attempt {
		raw *= b.Factor
	}
	return time.Duration(min(raw, float64(b.Cap)) * (0.5 + rand.Float64()/2))
}
\`\`\`

\`\`\`ts
function delay(policy: Backoff, attempt: number): number {
  const raw = Math.min(policy.cap, policy.base * policy.factor ** attempt);
  return raw * (0.5 + Math.random() / 2);
}
\`\`\`

## What changed in \`examples/ts/main.ts\`

\`\`\`diff
-export async function loadUser(id: string) {
-  return fetchJson(\`/api/users/\${id}\`);
+export async function loadUser(id: string, signal?: AbortSignal) {
+  return retry((s) => fetchJson(\`/api/users/\${id}\`, { signal: s }), { signal });
 }
\`\`\`

| Concept | Python | Go | TypeScript |
|---|---|---|---|
| Cancel | task cancel | \`ctx.Done()\` | \`AbortSignal\` |
| Stop early | not retried types | \`ErrPermanent\` | \`PermanentError\` |
| Give up | \`RetryError\` | wrapped \`%w\` | \`RetryError\` with \`cause\` |

Sources: \`examples/python/retry.py\` and \`examples/go/retry/retry.go\`.`;

const USAGE = { ...MOCK_USAGE, input: 9_200, output: 1_850, cacheRead: 48_000 };

/** The `edit` call's diff of `main.ts`, as the server writes it. */
const MAIN_PATCH = `--- examples/ts/main.ts
+++ examples/ts/main.ts
@@ -1,5 +1,6 @@
 import { fetchJson } from "./http";
+import { retry } from "./retry";
 
-export async function loadUser(id: string) {
-  return fetchJson(\`/api/users/\${id}\`);
+export async function loadUser(id: string, signal?: AbortSignal) {
+  return retry((s) => fetchJson(\`/api/users/\${id}\`, { signal: s }), { signal });
 }`;

/** A finished tool call. */
function done(
  id: string,
  name: string,
  args: JsonObject,
  text: string,
  patch?: string,
): AssistantPart {
  return finishedCall(toolCall({ id, name, args, ...(patch === undefined ? {} : { patch }) }), {
    text,
  });
}

function transcript(): ThreadView {
  return threadView({
    entries: [
      userRow({
        seq: 1,
        text: "Port the retry helper from examples/python/retry.py and the Go package to TypeScript, then use it in main.ts.",
      }),
      assistantRow({
        seq: 2,
        parts: [
          textPart("I'll read both versions first."),
          done("r-py", "read", { path: "examples/python/retry.py" }, PY_RETRY),
          done("r-go", "read", { path: "examples/go/retry/retry.go" }, GO_RETRY),
        ],
      }),
      assistantRow({
        seq: 3,
        parts: [
          textPart("Writing the port, then wiring it into `loadUser`."),
          done(
            "w-ts",
            "write",
            { path: "examples/ts/retry.ts", content: TS_RETRY },
            "Wrote 47 lines to examples/ts/retry.ts.",
          ),
          done(
            "e-ts",
            "edit",
            { path: "examples/ts/main.ts", oldText: TS_MAIN_BEFORE, newText: TS_MAIN_AFTER },
            "Replaced 1 block in examples/ts/main.ts.",
            MAIN_PATCH,
          ),
        ],
      }),
      assistantRow({
        seq: 4,
        parts: [
          done(
            "b-test",
            "bash",
            {
              command:
                "pnpm exec tsc --noEmit -p examples/ts && go test ./examples/go/... && python3 examples/python/retry.py",
            },
            "ok  \texample.com/examples/go/retry\t0.412s\nok",
          ),
        ],
      }),
      assistantRow({ seq: 5, parts: [textPart(ANSWER)], turnEnd: true, usage: USAGE }),
      userRow({
        seq: 6,
        text: "Show me much bigger files with complex code in all three languages.",
      }),
      assistantRow({
        seq: 7,
        parts: [
          textPart("Reading the three large samples."),
          done("big-ts", "read", { path: BIG_PATHS.ts }, BIG_TS),
          done("big-py", "read", { path: BIG_PATHS.py }, BIG_PY),
          done("big-go", "read", { path: BIG_PATHS.go }, BIG_GO),
        ],
      }),
      assistantRow({ seq: 8, parts: [textPart(BIG_ANSWER)], turnEnd: true, usage: USAGE }),
    ],
  });
}

/** MOCK ONLY: a root with one chat whose files are TypeScript, Python and Go, to judge highlighting. */
export function polyglotRoot(now: number): {
  root: RootSummary;
  threads: ChatListItem[];
  threadViews: Record<string, ThreadView>;
} {
  const rootId = POLYGLOT_ROOT_ID;
  const title = "Polyglot: retry helper in TypeScript, Python and Go";
  const head: ChatListItem = {
    id: rootId,
    rootId,
    parentId: null,
    kind: "head",
    title,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 9,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: now - 5_000,
  };
  const root: RootSummary = {
    id: rootId,
    title,
    repo: { path: "/Users/dev/code/pi-canopy", baseBranch: "main", baseSha: "4f2a9c1" },
    baseShortSha: "4f2a9c1",
    createdAt: now - 60 * 60_000,
    lastActivityAt: head.lastActivityAt,
    threadCount: 1,
    statusCounts: { idle: 1 },
  };
  return { root, threads: [head], threadViews: { [rootId]: transcript() } };
}
