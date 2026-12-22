/**
 * The `ctx.ui` a canopy session's extensions see (SP14). Passing one to `bindExtensions` makes
 * `ctx.hasUI` true, so extensions ask instead of assuming an answer.
 *
 * It is a plain object with every method as an own key. pi's runner spreads it into each
 * extension's context, and a Proxy loses its methods in that spread (SP17: superpowers crashed).
 *
 * - Dialogs (`select`, `confirm`, `input`, `editor`) go to the server as cards through
 *   `HostDialogs`. No answer (hold ran out, aborted, no server) is the extension's refusal value:
 *   `undefined`, or `false` for `confirm`.
 * - `notify`, `setStatus`, `setWidget` with lines, `setTitle` and the working message go to the
 *   server as `session.ui` notifications, which it may drop.
 * - TUI-only calls (components, editor, themes) do nothing, as in pi's RPC mode.
 */
import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Sdk } from "@/features/sdk/load-sdk";
import type { DialogAsk, HostDialogs } from "./host-dialogs";

/** Where pi keeps the theme `initTheme` loads (`theme.js`); its `theme` export reads it there. */
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");

/**
 * pi's current theme, loading the default one first when nothing has. Extensions read
 * `ctx.ui.theme` to color text, and the runner's spread reads the getter at bind time.
 */
function currentTheme(sdk: Sdk): Theme {
  const loaded: unknown = Reflect.get(globalThis, THEME_KEY);
  if (loaded instanceof sdk.Theme) return loaded;
  sdk.initTheme();
  const theme: unknown = Reflect.get(globalThis, THEME_KEY);
  if (!(theme instanceof sdk.Theme)) throw new Error("pi's initTheme loaded no theme");
  return theme;
}

export interface UiContextOptions {
  sdk: Sdk;
  sessionKey: string;
  dialogs: HostDialogs;
  holdMs: number;
  /** Sends fire-and-forget UI to the server. */
  notify: (method: string, args: unknown[]) => void;
}

export function createUiContext({
  sdk,
  sessionKey,
  dialogs,
  holdMs,
  notify,
}: UiContextOptions): ExtensionUIContext {
  const theme = currentTheme(sdk);
  const ask = (
    dialog: Omit<DialogAsk, "sessionKey">,
    opts: { signal?: AbortSignal; timeout?: number } | undefined,
  ): Promise<unknown> =>
    dialogs.ask(
      { sessionKey, ...dialog },
      {
        holdMs,
        ...(opts?.timeout === undefined ? {} : { timeout: opts.timeout }),
        ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
      },
    );
  const text = (answer: unknown): string | undefined =>
    typeof answer === "string" ? answer : undefined;

  return {
    async select(title, options, opts) {
      const answer = await ask({ kind: "select", title, options }, opts);
      return typeof answer === "string" && options.includes(answer) ? answer : undefined;
    },
    async confirm(title, message, opts) {
      return (await ask({ kind: "confirm", title, message }, opts)) === true;
    },
    async input(title, placeholder, opts) {
      return text(
        await ask(
          { kind: "input", title, ...(placeholder === undefined ? {} : { placeholder }) },
          opts,
        ),
      );
    },
    async editor(title, prefill) {
      return text(
        await ask({ kind: "editor", title, ...(prefill === undefined ? {} : { prefill }) }, {}),
      );
    },
    custom() {
      return Promise.reject(new Error("custom TUI components are not available in pi-canopy"));
    },
    notify(message, type) {
      notify("notify", [message, type ?? "info"]);
    },
    onTerminalInput() {
      return () => {};
    },
    setStatus(key, text) {
      notify("setStatus", [key, text ?? null]);
    },
    setWorkingMessage(message) {
      notify("setWorkingMessage", [message ?? null]);
    },
    setWorkingVisible() {},
    setWorkingIndicator() {},
    setHiddenThinkingLabel() {},
    setWidget(key: string, content: unknown) {
      // Component factories need a TUI; only plain lines reach the server.
      if (content === undefined) notify("setWidget", [key, null]);
      else if (Array.isArray(content) && content.every((line) => typeof line === "string")) {
        notify("setWidget", [key, content]);
      }
    },
    setFooter() {},
    setHeader() {},
    setTitle(title) {
      notify("setTitle", [title]);
    },
    pasteToEditor() {},
    setEditorText() {},
    getEditorText() {
      return "";
    },
    addAutocompleteProvider() {},
    setEditorComponent() {},
    getEditorComponent() {
      return undefined;
    },
    get theme() {
      return theme;
    },
    getAllThemes() {
      return [];
    },
    getTheme() {
      return undefined;
    },
    setTheme() {
      return { success: false, error: "themes cannot change in pi-canopy" };
    },
    getToolsExpanded() {
      return false;
    },
    setToolsExpanded() {},
  };
}
