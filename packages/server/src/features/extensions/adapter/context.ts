/**
 * The `ctx` an adapted pi extension's handlers and tools receive (FR-E5, FR-E6). pi's
 * `ExtensionContext` assumes a TUI session (`SessionManager`, `ModelRegistry`, dialogs); a server
 * run has none of them. The adapter hands extension code a lenient object instead:
 *
 * - `cwd` is the thread's worktree, not the loader's temp dir.
 * - `ctx.ui.confirm` resolves `false` and `ctx.ui.select` / `input` / `editor` resolve
 *   `undefined`, so a guard denies instead of hanging. `hasUI` is `true` so guards take that path.
 * - Every other `ctx.ui.*` call and every unknown `ctx.*` member is a no-op that logs once per
 *   extension. `ctx.ui.theme.*` returns the text it was given, so styled strings stay strings.
 *
 * Extension code is untyped JavaScript, so this is a plain record behind a `Proxy`; handlers take
 * `unknown` arguments (pi's `HandlerFn`).
 */
import type { SessionManager } from "@earendil-works/pi-coding-agent";

export type SkipLog = (api: string) => void;

/** Logs each skipped API once for this extension (FR-E6). */
export function createSkipLog(input: {
  readonly extensionId: string;
  readonly log: (line: string) => void;
}): SkipLog {
  const seen = new Set<string>();
  return (api) => {
    if (seen.has(api)) return;
    seen.add(api);
    input.log(`extension ${input.extensionId}: skipped ${api} (not supported on the server)`);
  };
}

/** Resolutions of the dialog methods: every dialog is denied or cancelled. */
const DIALOGS: Readonly<Record<string, unknown>> = {
  confirm: false,
  select: undefined,
  input: undefined,
  editor: undefined,
};

function inertFunction(skip: SkipLog, api: string): () => undefined {
  return () => {
    skip(api);
    return undefined;
  };
}

/** `theme.fg("accent", text)` and friends: return the last string argument unstyled. */
const themeProxy: Readonly<Record<string, unknown>> = new Proxy(
  {},
  {
    get: (_target, property) =>
      property === "then"
        ? undefined
        : (...args: unknown[]) => {
            const text = args.findLast((arg) => typeof arg === "string");
            return typeof text === "string" ? text : "";
          },
  },
);

function uiContext(skip: SkipLog): Readonly<Record<string, unknown>> {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== "string" || property === "then") return undefined;
        if (property === "theme") return themeProxy;
        if (property in DIALOGS) {
          const answer = DIALOGS[property];
          return () => {
            skip(`ctx.ui.${property} (resolved ${String(answer)})`);
            return Promise.resolve(answer);
          };
        }
        return inertFunction(skip, `ctx.ui.${property}`);
      },
    },
  );
}

/** A lenient `ExtensionContext` (plus the tool-context extras) for one extension. */
export function createExtensionContext(input: {
  readonly cwd: string;
  readonly skip: SkipLog;
  /**
   * The instance's one session. Shared by every call: extensions key state on its id
   * (pi-agent-browser names a long-lived browser after it), so a new id per call leaks.
   */
  readonly session: () => SessionManager;
  readonly signal?: AbortSignal;
}): Readonly<Record<string, unknown>> {
  const { skip } = input;
  const known: Record<string, unknown> = {
    ui: uiContext(skip),
    mode: "rpc",
    hasUI: true,
    cwd: input.cwd,
    model: undefined,
    scopedModels: [],
    thinkingLevel: undefined,
    signal: input.signal,
    isIdle: () => input.signal === undefined,
    isProjectTrusted: () => false,
    hasPendingMessages: () => false,
    getContextUsage: () => undefined,
    getSystemPrompt: () => "",
    abort: inertFunction(skip, "ctx.abort"),
    shutdown: inertFunction(skip, "ctx.shutdown"),
    compact: inertFunction(skip, "ctx.compact"),
    tools: [],
    executeTool: () => {
      skip("ctx.executeTool");
      return Promise.reject(new Error("ctx.executeTool is not supported on the server"));
    },
  };
  return new Proxy(known, {
    get: (target, property) => {
      if (typeof property !== "string" || property === "then") return undefined;
      if (property === "sessionManager") return input.session();
      if (property in target) return target[property];
      return inertFunction(skip, `ctx.${property}`);
    },
  });
}
