/**
 * Shells nobody uses go to sleep (sessions spec SH-5): canopy saves the folder and the last lines, and
 * ends the shell. The next key starts a new one below the old output.
 */
import type { ShellId } from "@pi-canopy/shared/shells/shell";
import { isAtFreePrompt, type Process } from "./processes";
import type { SavedScreen, ShellRecords } from "./shell-records";
import type { Tmux, TmuxPane } from "./tmux";

/** What a terminal sends by itself: focus, cursor position, and its answers about itself. */
// oxlint-disable-next-line no-control-regex -- terminal reports are control characters
const REPORTS = /\x1b\[[IO]|\x1b\[[?>=]?[\d;]*[cRn]|\x1b[\]P][^\x07\x1b]*(?:\x07|\x1b\\)/g;
/** Enter, Ctrl-C, Ctrl-U and Ctrl-D leave nothing typed at a prompt. */
const EMPTIES = new Set(["\r", "\n", "\x03", "\x15", "\x04"]);

/**
 * Whether a prompt has text on it after `keys`. It can say yes for an empty one (after Backspace, or
 * the `q` that leaves `less`): that shell stays awake until the next Enter.
 */
export function hasTextAfter(keys: string, hadText: boolean): boolean {
  const last = keys.replace(REPORTS, "").at(-1);
  return last === undefined ? hadText : !EMPTIES.has(last);
}

/** `2h ago`. */
function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** The saved lines, and below them one that says the shell slept and what is `next`. */
export function screenWithNote({
  saved,
  program,
  next,
  now = Date.now(),
}: {
  saved: SavedScreen;
  program: string;
  next: string;
  now?: number;
}): string {
  const note = `── ${program} slept ${ago(now - saved.sleptAt)}. ${next} ──`;
  return `${saved.screen}\x1b[0m\n\n\x1b[90m${note}\x1b[0m\n\n`;
}

/** Puts every shell to sleep that is quiet for `afterMs`. Returns the ones that sleep now. */
export async function sleepQuietShells({
  running: { panes, processes },
  records,
  tmux,
  afterMs,
  hasText,
}: {
  running: {
    readonly panes: ReadonlyMap<string, TmuxPane>;
    readonly processes: ReadonlyMap<number, Process>;
  };
  records: ShellRecords;
  tmux: Tmux;
  afterMs: number;
  /** A command is typed at its prompt, and not sent. */
  hasText: (id: ShellId) => boolean;
}): Promise<readonly ShellId[]> {
  const asleep: ShellId[] = [];
  for (const [name, pane] of panes) {
    const id = records.get(name)?.id;
    if (id === undefined || hasText(id)) continue;
    if (Date.now() - pane.activeAt < afterMs) continue;
    if (!isAtFreePrompt(processes, pane.pid)) continue;
    const screen = await tmux.screen(id);
    // Closed while its screen was read.
    if (records.get(id) === undefined) continue;
    // Before the kill: an open browser sees its shell end, and asks whether it sleeps.
    records.saveScreen(id, { folder: pane.folder, screen, sleptAt: Date.now() });
    await tmux.killIfQuietSince(id, pane.activeAt);
    if (await tmux.has(id)) records.dropScreen(id);
    else asleep.push(id);
  }
  return asleep;
}
