/**
 * canopy's default extension deny-lists per session role (option1-rewrite.md, "Deny-list (D7)";
 * spikes/sp4.md, sp15.md). The server shows them in Settings, stores the user's edits, and sends
 * the list each `session.open` uses; a host given no list uses these.
 */
import { z } from "zod";

export const DenyEntrySchema = z.object({
  /**
   * A top-level extension's folder or file name under `extensions/` (`idle`, `pi-notify.ts`), or
   * a package's name (`pi-vim`, `@juicesharp/rpiv-ask-user-question`).
   */
  name: z.string().min(1),
  reason: z.string(),
});
export type DenyEntry = z.infer<typeof DenyEntrySchema>;

const PROCESS_STATE = "keeps process-wide state that breaks with two sessions in one host";
const HEADLESS = "does nothing without a terminal, or writes to stdout";

/** Nodes share a host, so process-wide state and terminal-only extensions stay out (SP4, SP15). */
export const NODE_DENY_LIST: readonly DenyEntry[] = [
  { name: "idle", reason: `${PROCESS_STATE}: one heartbeat per pid; /idle close stops the host` },
  { name: "subagents", reason: `${PROCESS_STATE}: each load aborts the previous session's poller` },
  { name: "peers", reason: `${PROCESS_STATE}: a second session evicts the first's registry entry` },
  { name: "lens-lite", reason: `${PROCESS_STATE}: keys state by process.cwd() at load` },
  { name: "pi-skill-toggle", reason: `${PROCESS_STATE}: keys state by process.cwd() at load` },
  {
    name: "image-preview.off",
    reason: `${HEADLESS}; also adds exit listeners on every session`,
  },
  { name: "pi-notify.ts", reason: HEADLESS },
  { name: "pi-tmux-scrollback", reason: HEADLESS },
  {
    name: "@juicesharp/rpiv-ask-user-question",
    reason: "canopy's ask card replaces it",
  },
  { name: "@ogulcancelik/pi-minimal-footer", reason: HEADLESS },
  { name: "@tmustier/pi-tab-status", reason: HEADLESS },
  { name: "pi-vim", reason: HEADLESS },
  { name: "git-worktrees", reason: "canopy owns worktrees" },
  {
    name: "pi-lens",
    reason:
      "answers from another session's worktree in a shared host; its language servers cost about 1 GB per session",
  },
  // pi-agent-browser-native is allowed: two sessions in one host each get their own browser
  // session and lock claim, and closing a session closes its browser (spikes/sp4.md, addendum).
];

/** A terminal tab has its own host, so only what cannot work outside pi's TUI stays out. */
export const TERMINAL_DENY_LIST: readonly DenyEntry[] = [
  { name: "idle", reason: "/idle close would stop canopy's host, not a terminal" },
  { name: "git-worktrees", reason: "canopy owns worktrees" },
  { name: "pi-tmux-scrollback", reason: HEADLESS },
  { name: "@ogulcancelik/pi-minimal-footer", reason: HEADLESS },
  { name: "@tmustier/pi-tab-status", reason: HEADLESS },
  { name: "pi-vim", reason: HEADLESS },
];
