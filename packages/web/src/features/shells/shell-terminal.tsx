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
import type { ShellStatus } from "./shell-status";

const FONT = '"JetBrains Mono Variable", ui-monospace, monospace';
const FONT_SIZE = 13;
/** The server keeps as many (`HISTORY_LINES` in core). */
const SCROLLBACK = 5_000;

const STARTS_ON_KEY: ReadonlySet<ShellStatus["kind"]> = new Set([
  "not_started",
  "asleep",
  "no_tmux",
  "failed",
]);

/** Set on the terminal's element, for the verify journeys: xterm draws its rows late. */
const STATUS_ATTRIBUTE = "data-shell-status";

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
 * next connection gets its screen and history again.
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

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    let isGone = false;
    let kind: ShellStatus["kind"] = "connecting";
    const setStatus = (next: ShellStatus) => {
      kind = next.kind;
      report(next);
    };

    const terminal = new Terminal({
      fontFamily: FONT,
      fontSize: FONT_SIZE,
      lineHeight: 1.4,
      scrollback: SCROLLBACK,
      cursorBlink: true,
      macOptionIsMeta: true,
      // The width of its scrollbar.
      overviewRuler: { width: 8 },
      theme: themeOf(element),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);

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
      if (data instanceof ArrayBuffer) {
        terminal.write(new Uint8Array(data));
        return;
      }
      if (typeof data !== "string") return;
      const message = ShellServerMessageSchema.parse(JSON.parse(data));
      if (message.type === "failed") {
        setStatus({ kind: "failed", message: message.message });
        return;
      }
      if (message.type === "attached" || message.type === "asleep") terminal.reset();
      setStatus({ kind: message.type });
    });
    socket.addEventListener("close", ({ code }) => {
      if (isGone) return;
      if (code === SHELL_CLOSE.ended || code === SHELL_CLOSE.notAllowed) {
        socket.close();
        setStatus({ kind: code === SHELL_CLOSE.ended ? "ended" : "off" });
        return;
      }
      setStatus({ kind: "connecting" });
    });

    const encoder = new TextEncoder();
    terminal.onData((keys) => {
      if (STARTS_ON_KEY.has(kind)) {
        setStatus({ kind: "starting" });
        send({ type: "start" });
        return;
      }
      // While it starts the server holds the keys back until the shell can take them.
      if (kind === "attached" || kind === "starting") socket.send(encoder.encode(keys));
    });
    // Mouse reports of old programs: bytes, not text.
    terminal.onBinary((bytes) => {
      if (kind === "attached") socket.send(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
    });
    terminal.onResize(() => {
      if (socket.readyState === WebSocket.OPEN) sendSize();
    });

    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    });
    const open = () => {
      if (isGone) return;
      terminal.open(element);
      fit.fit();
      observer.observe(element);
      socket.reconnect();
      if (element.closest("[data-pane='focused']") !== null) terminal.focus();
    };
    // xterm measures one letter when it opens, so the font has to be there.
    document.fonts.load(`${FONT_SIZE}px ${FONT}`).then(open, open);

    return () => {
      isGone = true;
      observer.disconnect();
      socket.close();
      terminal.dispose();
      report({ kind: "connecting" });
    };
  }, [shellId]);

  return (
    <div
      ref={box}
      role="group"
      aria-label={label}
      {...{ [STATUS_ATTRIBUTE]: status.kind }}
      className="absolute inset-x-4 inset-y-3 overflow-hidden"
    />
  );
}
