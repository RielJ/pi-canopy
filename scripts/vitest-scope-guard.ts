/**
 * Subagents run only the tests for what they changed. A run that collects more than
 * `SUBAGENT_FILE_LIMIT` test files fails before any worker starts, with the commands to use instead.
 * The full suite runs once per merge batch, through the test coordinator (`request_test`), which
 * queues it and reuses a recent PASS.
 *
 * Wired in as a plugin in every vitest config (root and each package), so `vitest run`,
 * `pnpm test`, `just test` and a run from inside a package all pass through it. A plugin, not a
 * `reporters` entry: `--reporter=dot` replaces configured reporters, but cannot drop this one.
 *
 * Callers (environment set by the pi subagents extension):
 * - `PI_TEST_RUNNER=1`: a `request_test` run by the coordinator. Never limited.
 * - `PI_SUBAGENT_DEPTH` above 0: a subagent. Limited.
 * - `PI_CANOPY_BUILD=1`: a pi-canopy build thread's bash (`runs/build-tools.ts`). Limited, and
 *   told nothing about `request_test`, which build threads don't have.
 * - Neither: a person or the top-level agent. Runs, with a one-line note on a full run.
 */
import type { Reporter, TestSpecification, Vitest } from "vitest/node";

/** The largest feature folder holds 29 test files, so a whole-folder run still fits. */
export const SUBAGENT_FILE_LIMIT = 30;

export type Caller = "coordinator" | "build" | "subagent" | "person";

export type ScopeVerdict =
  | { kind: "run" }
  | { kind: "note"; message: string }
  | { kind: "block"; message: string };

export function callerOf(env: NodeJS.ProcessEnv): Caller {
  if (env.PI_TEST_RUNNER === "1") return "coordinator";
  if (env.PI_CANOPY_BUILD === "1") return "build";
  const depth = Number.parseInt(env.PI_SUBAGENT_DEPTH ?? "0", 10);
  return Number.isInteger(depth) && depth > 0 ? "subagent" : "person";
}

export function scopeVerdict({ caller, files }: { caller: Caller; files: number }): ScopeVerdict {
  if (caller === "coordinator" || files <= SUBAGENT_FILE_LIMIT) return { kind: "run" };
  if (caller === "person") {
    return {
      kind: "note",
      message: `note: full run of ${files} test files. Subagents are stopped above ${SUBAGENT_FILE_LIMIT} (scripts/vitest-scope-guard.ts).`,
    };
  }
  const who = caller === "build" ? "a pi-canopy build thread" : "a subagent";
  const fullSuite =
    caller === "build"
      ? ["The full suite runs when the user merges your build; do not run it yourself."]
      : [
          "The full suite runs once per merge batch, through the coordinator:",
          '  request_test({"test": "just ci"})',
        ];
  return {
    kind: "block",
    message: [
      `Stopped: this run collects ${files} test files; ${who} may run at most ${SUBAGENT_FILE_LIMIT}.`,
      "Run the tests for what you changed:",
      "  pnpm exec vitest run <path/to/changed.test.ts> ...",
      "  pnpm exec vitest run <your feature folder>",
      "  pnpm exec vitest related --run <changed source files>   (if it picks few files)",
      ...fullSuite,
    ].join("\n"),
  };
}

/** Thrown from `onTestRunStart`, so the run ends before any test file loads. */
export class TestScopeError extends Error {
  override name = "TestScopeError";
}

function guardReporter(vitest: Vitest): Reporter {
  return {
    onTestRunStart(specifications: ReadonlyArray<TestSpecification>) {
      const verdict = scopeVerdict({
        caller: callerOf(process.env),
        files: new Set(specifications.map((spec) => spec.moduleId)).size,
      });
      if (verdict.kind === "note") vitest.logger.log(verdict.message);
      if (verdict.kind === "block") {
        vitest.logger.error(verdict.message);
        throw new TestScopeError(verdict.message);
      }
    },
  };
}

/**
 * One guard per vitest instance. Each project's plugin calls `configureVitest`, and Vite bundles
 * each config file on its own, so every config holds a separate copy of this module: a module-level
 * set would not see the others. `Symbol.for` is shared across copies.
 */
const GUARDED = Symbol.for("pi-canopy.test-scope-guard");

export function scopeGuard() {
  return {
    name: "pi-canopy:test-scope-guard",
    configureVitest({ vitest }: { vitest: Vitest & { [GUARDED]?: true } }) {
      if (vitest[GUARDED]) return;
      vitest[GUARDED] = true;
      // Reporters are built from this list after `configureVitest`, CLI `--reporter` included.
      vitest.config.reporters.push(guardReporter(vitest));
    },
  };
}
