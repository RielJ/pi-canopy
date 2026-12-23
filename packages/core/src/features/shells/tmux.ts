/**
 * The tmux that holds canopy's shells (sessions spec SH-3). It has a socket of its own, so shells
 * survive a canopy restart and never mix with the owner's tmux, whose config is not read either.
 * One tmux session per shell, named by the shell's id.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { ShellId } from "@pi-canopy/shared/shells/shell";

/**
 * `tmux -L` of the canopy on `dataDir`: `pi-canopy` for the owner's own. Another data folder (a test
 * run, a second canopy) gets its own, so neither sees nor stops the other's shells.
 */
export function tmuxSocketFor({
  dataDir,
  defaultDataDir,
}: {
  dataDir: string;
  defaultDataDir: string;
}): string {
  if (dataDir === defaultDataDir) return "pi-canopy";
  return `pi-canopy-${createHash("sha256").update(dataDir).digest("hex").slice(0, 8)}`;
}

/** Lines a shell keeps, and the most a client gets when it attaches. */
export const HISTORY_LINES = 5_000;

/** Where Homebrew installs, which a server started at login may not have on its PATH. */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * - No status line, no prefix key: a shell looks and types like a plain terminal.
 * - `smcup@:rmcup@`: tmux draws on the normal screen, so output scrolls into the browser's own
 *   scrollback, which the wheel, a finger and text selection already work on.
 * - `window-size latest`: a shell open twice has the size of the one used last.
 */
const OPTIONS: readonly (readonly string[])[] = [
  ["set", "-g", "status", "off"],
  ["set", "-g", "prefix", "None"],
  ["set", "-g", "history-limit", String(HISTORY_LINES)],
  ["set", "-g", "window-size", "latest"],
  ["set", "-g", "default-terminal", "tmux-256color"],
  ["set", "-g", "focus-events", "on"],
  ["set", "-s", "escape-time", "0"],
  ["set", "-s", "terminal-features", "xterm*:RGB:clipboard:title"],
  ["set", "-s", "terminal-overrides", "xterm*:smcup@:rmcup@"],
];

/** The variables a shell gets from the server. The rest are canopy's own, not the owner's. */
const KEPT_ENV = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "SSH_AUTH_SOCK", "LANG", "LC_ALL"];

function loginShell(): string {
  return process.env.SHELL ?? userInfo().shell ?? "/bin/sh";
}

/** `zsh`. */
export function shellProgram(): string {
  return loginShell().split("/").at(-1) ?? "sh";
}

function tmuxEnv(): Record<string, string> {
  const env: Record<string, string> = { TERM: "xterm-256color", SHELL: loginShell() };
  for (const name of KEPT_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  env["LANG"] ??= "en_US.UTF-8";
  return env;
}

/** Prints a file, deletes it, and becomes the login shell. */
const REPLAY = 'cat -- "$1"; rm -f -- "$1"; exec "$2" -l';
const REPLAY_MAX_MS = 2_000;

export type TmuxPane = {
  readonly pid: number;
  /** The folder it is in now. */
  readonly folder: string;
  /** When it last printed something, the echo of a key included; whole seconds, in ms. */
  readonly activeAt: number;
};

/** One attached client: a terminal on this side, the shell on the other. */
export type TmuxClient = {
  write(data: Uint8Array): void;
  resize(size: TerminalSize): void;
  /** Leaves the shell running. */
  detach(): void;
};
export type TerminalSize = { readonly cols: number; readonly rows: number };

export type Tmux = {
  isInstalled(): boolean;
  /** Every shell that runs, by its id. Empty when tmux does not run. */
  panes(): Promise<ReadonlyMap<string, TmuxPane>>;
  has(id: ShellId): Promise<boolean>;
  /** `replay` is printed above the first prompt. */
  start(input: { id: ShellId; folder: string; size: TerminalSize; replay?: string }): Promise<void>;
  kill(id: ShellId): Promise<void>;
  /** Kills it unless it printed something after `activeAt`. tmux checks and kills in one step. */
  killIfQuietSince(id: ShellId, activeAt: number): Promise<void>;
  /** Its last {@link HISTORY_LINES} lines, with colors, without the empty ones at the end. */
  screen(id: ShellId): Promise<string>;
  /** What scrolled off the top of its screen, with colors. */
  history(id: ShellId): Promise<string>;
  attach(input: {
    id: ShellId;
    size: TerminalSize;
    onData: (data: Uint8Array) => void;
    /** Not called after `detach`. `code` is 0 when the shell ended or the client was detached. */
    onExit: (code: number) => void;
  }): TmuxClient;
  attachCommand(id: ShellId): string;
};

export class TmuxError extends Error {
  override name = "TmuxError";
}

export function createTmux({
  socket,
  find = () =>
    Bun.which("tmux", { PATH: [process.env.PATH ?? "", ...EXTRA_PATH].join(":") }) ?? undefined,
}: {
  /** `tmux -L`. */
  socket: string;
  /** The tmux binary; undefined when it is not installed. Asked every time: it may be installed later. */
  find?: () => string | undefined;
}): Tmux {
  function command(args: readonly string[]): string[] {
    const binary = find();
    if (binary === undefined) throw new TmuxError("tmux is not installed");
    // -u: UTF-8 whatever the locale. No config file: the owner's prefix and plugins stay out.
    return [binary, "-u", "-L", socket, "-f", "/dev/null", ...args];
  }

  /** Runs tmux commands in order, in one process. */
  async function run(
    ...commands: readonly (readonly string[])[]
  ): Promise<{ code: number; out: string; err: string }> {
    const args = commands.flatMap((one, index) => (index === 0 ? one : [";", ...one]));
    const child = Bun.spawn(command(args), {
      env: tmuxEnv(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, out, err };
  }

  const has: Tmux["has"] = async (id) => (await run(["has-session", "-t", `=${id}`])).code === 0;

  return {
    isInstalled: () => find() !== undefined,

    async panes() {
      const panes = new Map<string, TmuxPane>();
      if (find() === undefined) return panes;
      const format = "#{session_name} #{pane_pid} #{window_activity} #{pane_current_path}";
      const { code, out } = await run(["list-panes", "-a", "-F", format]);
      if (code !== 0) return panes;
      for (const line of out.split("\n")) {
        const [, id, pid, active, folder] = /^(\S+) (\d+) (\d+) (.*)$/.exec(line) ?? [];
        if (id === undefined || panes.has(id)) continue;
        panes.set(id, {
          pid: Number(pid),
          folder: folder ?? "",
          activeAt: Number(active) * 1_000,
        });
      }
      return panes;
    },

    has,

    async start({ id, folder, size, replay }) {
      const { cols, rows } = size;
      const newSession = [
        "new-session",
        "-d",
        "-s",
        id,
        "-c",
        folder,
        "-x",
        String(cols),
        "-y",
        String(rows),
      ];
      // mkdtemp's folder is only the owner's to read, as the output may hold secrets.
      const dir = replay === undefined ? undefined : await mkdtemp(join(tmpdir(), "canopy-shell-"));
      try {
        const file = dir === undefined ? undefined : join(dir, "screen");
        if (file !== undefined) {
          await writeFile(file, replay ?? "");
          newSession.push("/bin/sh", "-c", REPLAY, "sh", file, loginShell());
        }
        const { code, err } = await run(["start-server"], ...OPTIONS, newSession);
        if (code !== 0) {
          // Two devices can press a key at the same moment: the second one finds it running.
          if (await has(id)) return;
          throw new TmuxError(err.trim() || `tmux exited with ${code}`);
        }
        // Printed before anyone attaches, so it is in the history they get.
        const until = Date.now() + REPLAY_MAX_MS;
        while (file !== undefined && existsSync(file) && Date.now() < until) await Bun.sleep(10);
      } finally {
        if (dir !== undefined) await rm(dir, { recursive: true, force: true });
      }
    },

    async kill(id) {
      if (find() === undefined) return;
      await run(["kill-session", "-t", `=${id}`]);
    },

    async killIfQuietSince(id, activeAt) {
      const isQuiet = `#{==:#{window_activity},${activeAt / 1_000}}`;
      await run(["if-shell", "-F", "-t", `=${id}:`, isQuiet, `kill-session -t =${id}`]);
    },

    async screen(id) {
      // -J: a line that wrapped is one line again, so it fits the next screen's width.
      const { code, out, err } = await run([
        "capture-pane",
        "-p",
        "-e",
        "-J",
        "-S",
        `-${HISTORY_LINES}`,
        "-t",
        `=${id}:`,
      ]);
      if (code !== 0) throw new TmuxError(err.trim() || `tmux exited with ${code}`);
      return out.trimEnd().split("\n").slice(-HISTORY_LINES).join("\n");
    },

    async history(id) {
      const target = `=${id}:`;
      const { code, out } = await run(
        ["display-message", "-p", "-t", target, "#{history_size}"],
        ["capture-pane", "-p", "-e", "-S", `-${HISTORY_LINES}`, "-E", "-1", "-t", target],
      );
      const firstBreak = out.indexOf("\n");
      // With no history, `-E -1` still prints the first line of the screen.
      if (code !== 0 || out.slice(0, firstBreak) === "0") return "";
      return out.slice(firstBreak + 1);
    },

    attach({ id, size, onData, onExit }) {
      let isDetached = false;
      const child = Bun.spawn(command(["attach-session", "-t", `=${id}`]), {
        env: tmuxEnv(),
        terminal: {
          ...size,
          data: (_terminal, data) => {
            if (!isDetached) onData(data);
          },
        },
      });
      void child.exited.then((code) => {
        child.terminal?.close();
        if (!isDetached) onExit(code);
      });
      return {
        write: (data) => void child.terminal?.write(data),
        resize: ({ cols, rows }) => child.terminal?.resize(cols, rows),
        detach: () => {
          isDetached = true;
          child.kill();
        },
      };
    },

    attachCommand: (id) => `tmux -L ${socket} attach -t ${id}`,
  };
}
