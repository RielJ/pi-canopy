import type { SyncClient } from "@/features/sync/sync-client";
import { useSyncClient } from "@/features/sync/sync-provider";
import { cn } from "@/lib/utils";
import type { ShellId } from "@pi-canopy/shared/shells/shell";
import {
  SHELL_CLOSE,
  type ShellClientMessage,
  ShellServerMessageSchema,
  shellSocketPath,
} from "@pi-canopy/shared/shells/shell-socket";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import ReconnectingWebSocket from "partysocket/ws";
import { useEffect, useEffectEvent, useRef } from "react";
import { createKeptScreens, type KeptScreens } from "./kept-screens";
import type { ShellStatus } from "./shell-status";

const FONT = '"JetBrains Mono Variable", ui-monospace, monospace';
const FONT_SIZE = 13;
/** The server keeps as many (`HISTORY_LINES` in core). */
const SCROLLBACK = 5_000;

/** xterm measures one letter when it opens, so the font has to be there. */
export const loadShellFont = () => document.fonts.load(`${FONT_SIZE}px ${FONT}`);

/** Screens kept after their page is left. Each holds up to {@link SCROLLBACK} lines. */
const KEPT_SCREENS = 2;
/** Clears the screen and its history, in order with the writes around it, unlike `reset()`. */
const FULL_RESET = "\x1bc";

type Screen = { terminal: Terminal; fit: FitAddon; dispose(): void };

/** Per sign-in: the sync client goes when the device is signed out, and its screens with it. */
const screensOf = new WeakMap<SyncClient, KeptScreens<Screen>>();

function keptScreens(client: SyncClient): KeptScreens<Screen> {
  const known = screensOf.get(client);
  if (known !== undefined) return known;
  const created = createKeptScreens<Screen>(KEPT_SCREENS);
  screensOf.set(client, created);
  return created;
}

function createScreen(): Screen {
  const terminal = new Terminal({
    fontFamily: FONT,
    fontSize: FONT_SIZE,
    lineHeight: 1.4,
    scrollback: SCROLLBACK,
    cursorBlink: true,
    macOptionIsMeta: true,
    // The width of its scrollbar.
    overviewRuler: { width: 8 },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  return { terminal, fit, dispose: () => terminal.dispose() };
}

const STARTS_ON_KEY: ReadonlySet<ShellStatus["kind"]> = new Set([
  "not_started",
  "asleep",
  "no_tmux",
  "failed",
]);

/** Set on the terminal's element, for the verify journeys: xterm draws its rows late. */
const STATUS_ATTRIBUTE = "data-shell-status";
/** On the terminal's element while it shows what was there before the connection it waits for. */
const OLD_SCREEN_ATTRIBUTE = "data-old-screen";

function socketUrl(id: ShellId): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}${shellSocketPath(id)}`;
}

/** The app's own colors. xterm takes no `var()`, and only opaque ones. */
function themeOf(element: Element): ITheme {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const colors = {
    black: token("muted"),
    red: token("status-failed"),
    green: token("status-done"),
    yellow: token("status-attention"),
    blue: token("status-running"),
    magenta: token("status-building"),
    cyan: token("primary"),
    white: token("foreground"),
  };
  return {
    ...colors,
    background: token("background"),
    foreground: token("foreground"),
    cursor: token("foreground"),
    cursorAccent: token("background"),
    selectionBackground: token("muted"),
    scrollbarSliderBackground: token("muted"),
    scrollbarSliderHoverBackground: token("muted-foreground"),
    scrollbarSliderActiveBackground: token("muted-foreground"),
    overviewRulerBorder: token("background"),
    brightBlack: token("muted-foreground"),
    brightRed: colors.red,
    brightGreen: colors.green,
    brightYellow: colors.yellow,
    brightBlue: colors.blue,
    brightMagenta: colors.magenta,
    brightCyan: colors.cyan,
    brightWhite: colors.white,
  };
}

/**
 * The shell's screen, on its own socket. Nothing runs until the first key (SH-2), which only starts
 * it. Unmounting, or a pane hidden by a zoom, lets go of the socket and leaves the shell running; the
 * next connection gets its screen and history again. Until those arrive, a shell left a moment ago
 * shows the screen it had, dimmed.
 */
export function ShellTerminal({
  shellId,
  status,
  label,
  onStatus,
}: {
  shellId: ShellId;
  status: ShellStatus;
  label: string;
  onStatus: (status: ShellStatus) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const report = useEffectEvent(onStatus);
  const client = useSyncClient();

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    let isGone = false;
    let kind: ShellStatus["kind"] = "connecting";
    const setStatus = (next: ShellStatus) => {
      kind = next.kind;
      report(next);
    };

    const kept = keptScreens(client);
    const screen = kept.take(shellId) ?? createScreen();
    const { terminal, fit } = screen;
    // The app's theme may have changed since the screen was kept.
    terminal.options.theme = themeOf(element);
    const showsOld = (isOld: boolean) => element.toggleAttribute(OLD_SCREEN_ATTRIBUTE, isOld);
    /** The next bytes are a whole new screen. The old one stays until they are here. */
    let startsOver = false;

    // Nothing typed while the socket is down is sent later: it would land in whatever runs then.
    const socket = new ReconnectingWebSocket(socketUrl(shellId), undefined, {
      startClosed: true,
      maxEnqueuedMessages: 0,
    });
    socket.binaryType = "arraybuffer";
    const send = (message: ShellClientMessage) => socket.send(JSON.stringify(message));
    const sendSize = () => send({ type: "size", cols: terminal.cols, rows: terminal.rows });

    socket.addEventListener("open", sendSize);
    socket.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      // The screen may be on another page already.
      if (isGone) return;
      if (data instanceof ArrayBuffer) {
        if (startsOver) {
          startsOver = false;
          terminal.write(FULL_RESET);
          showsOld(false);
        }
        terminal.write(new Uint8Array(data));
        return;
      }
      if (typeof data !== "string") return;
      const message = ShellServerMessageSchema.parse(JSON.parse(data));
      if (message.type === "failed") {
        setStatus({ kind: "failed", message: message.message });
        return;
      }
      if (message.type === "attached" || message.type === "asleep") startsOver = true;
      setStatus({ kind: message.type });
    });
    socket.addEventListener("close", ({ code }) => {
      if (isGone) return;
      if (code === SHELL_CLOSE.ended || code === SHELL_CLOSE.notAllowed) {
        socket.close();
        setStatus({ kind: code === SHELL_CLOSE.ended ? "ended" : "off" });
        if (code === SHELL_CLOSE.notAllowed) kept.clear();
        return;
      }
      showsOld(true);
      setStatus({ kind: "connecting" });
    });

    const encoder = new TextEncoder();
    const onKeys = terminal.onData((keys) => {
      if (STARTS_ON_KEY.has(kind)) {
        setStatus({ kind: "starting" });
        send({ type: "start" });
        return;
      }
      // While it starts the server holds the keys back until the shell can take them.
      if (kind === "attached" || kind === "starting") socket.send(encoder.encode(keys));
    });
    // Mouse reports of old programs: bytes, not text.
    const onMouse = terminal.onBinary((bytes) => {
      if (kind === "attached") socket.send(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
    });
    const onResize = terminal.onResize(() => {
      if (socket.readyState === WebSocket.OPEN) sendSize();
    });

    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    });
    const open = () => {
      if (isGone) return;
      // A kept one is already open: xterm only needs its element back in the page.
      if (terminal.element === undefined) terminal.open(element);
      else {
        showsOld(true);
        element.append(terminal.element);
      }
      fit.fit();
      observer.observe(element);
      socket.reconnect();
      if (element.closest("[data-pane='focused']") !== null) terminal.focus();
    };
    if (terminal.element === undefined) loadShellFont().then(open, open);
    else open();

    return () => {
      isGone = true;
      observer.disconnect();
      socket.close();
      for (const listener of [onKeys, onMouse, onResize]) listener.dispose();
      // Only a screen the shell drew is worth showing again.
      if (kind === "attached" || (kind === "connecting" && terminal.element !== undefined)) {
        terminal.blur();
        terminal.element?.remove();
        kept.keep(shellId, screen);
      } else {
        screen.dispose();
      }
      report({ kind: "connecting" });
    };
  }, [client, shellId]);

  return (
    <div
      ref={box}
      role="group"
      aria-label={label}
      {...{ [STATUS_ATTRIBUTE]: status.kind }}
      className={cn(
        "absolute inset-x-4 inset-y-3 overflow-hidden transition-opacity motion-reduce:transition-none",
        "data-old-screen:opacity-60",
      )}
    />
  );
}
