/** One browser on one shell: a `tmux attach` whose terminal is the socket. */
import { stat } from "node:fs/promises";
import {
  type ShellClientMessage,
  ShellClientMessageSchema,
  type ShellServerMessage,
} from "@pi-canopy/shared/shells/shell-socket";
import { WS_CLOSE } from "@pi-canopy/shared/sync/sync";
import type { Logger } from "pino";
import type { RawData, WebSocket } from "ws";
import type { SavedScreen, ShellRecord } from "./shell-records";
import { screenWithNote } from "./sleep";
import { shellProgram, type TerminalSize, type Tmux, type TmuxClient } from "./tmux";

/** A browser this far behind is dropped; when it is back it gets the screen as it is then. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

function bytesOf(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? Buffer.from(data) : data;
}

function parseMessage(data: RawData): ShellClientMessage | undefined {
  try {
    return ShellClientMessageSchema.safeParse(JSON.parse(bytesOf(data).toString("utf8"))).data;
  } catch {
    return undefined;
  }
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

export function connectShell({
  ws,
  shell,
  tmux,
  savedScreen,
  onStarted,
  onKeys,
  onEnded,
  log,
}: {
  ws: WebSocket;
  shell: ShellRecord;
  tmux: Tmux;
  /** What the shell left when it fell asleep; undefined when it does not sleep. */
  savedScreen: () => SavedScreen | undefined;
  onStarted: () => void;
  /** Keys the shell got. */
  onKeys: (keys: string) => void;
  /** The shell itself ended, as by `exit`. */
  onEnded: () => void;
  log: Logger;
}): void {
  const { id, folder } = shell;
  let size: TerminalSize | undefined;
  let client: TmuxClient | undefined;
  /** Messages run one after another: a `start` must not overtake the attach before it. */
  let queue = Promise.resolve();

  const isOpen = () => ws.readyState === ws.OPEN;
  const send = (message: ShellServerMessage) => {
    if (isOpen()) ws.send(JSON.stringify(message));
  };
  const sendBytes = (data: Uint8Array) => {
    if (!isOpen()) return;
    ws.send(data, { binary: true });
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.close(WS_CLOSE.slowConsumer, "slow consumer");
  };

  async function attach(at: TerminalSize): Promise<void> {
    const history = await tmux.history(id);
    if (!isOpen()) return;
    send({ type: "attached" });
    // tmux clears the screen when it attaches, so push the history above it first.
    if (history !== "") {
      sendBytes(Buffer.from(`${history.replaceAll("\n", "\r\n")}\x1b[0m${"\r\n".repeat(at.rows)}`));
    }
    client = tmux.attach({
      id,
      size: at,
      onData: sendBytes,
      onExit: (code) => {
        client = undefined;
        void afterExit(code).catch((err: unknown) => log.error({ err, id }, "shell exit failed"));
      },
    });
  }

  async function afterExit(code: number): Promise<void> {
    if (await tmux.has(id)) {
      // Detached from outside. The browser connects again.
      ws.close(WS_CLOSE.goingAway, "detached");
      return;
    }
    if (savedScreen() !== undefined) sendStopped();
    else if (code === 0) onEnded();
    // tmux itself was killed: the shell is still wanted.
    else sendStopped();
  }

  /** Nothing runs. A sleeping shell shows what it left (SH-5). */
  function sendStopped(): void {
    const saved = savedScreen();
    if (saved === undefined) return send({ type: "not_started" });
    send({ type: "asleep" });
    const next = "Press any key for a new shell in the same folder.";
    const screen = screenWithNote({ saved, program: shellProgram(), next });
    sendBytes(Buffer.from(screen.replaceAll("\n", "\r\n")));
  }

  async function start(at: TerminalSize): Promise<void> {
    if (!tmux.isInstalled()) return send({ type: "no_tmux" });
    if (!(await tmux.has(id))) {
      const saved = savedScreen();
      const isBack = saved !== undefined && (await isFolder(saved.folder));
      const startIn = isBack ? saved.folder : folder;
      if (!(await isFolder(startIn))) {
        return send({ type: "failed", message: `${startIn} is gone.` });
      }
      const next = isBack ? "New shell in the same folder." : `New shell in ${startIn}.`;
      await tmux.start({
        id,
        folder: startIn,
        size: at,
        ...(saved === undefined
          ? {}
          : { replay: screenWithNote({ saved, program: shellProgram(), next }) }),
      });
      onStarted();
    }
    await attach(at);
  }

  async function onMessage(message: ShellClientMessage): Promise<void> {
    if (message.type === "size") {
      const isFirst = size === undefined;
      size = { cols: message.cols, rows: message.rows };
      if (client !== undefined) client.resize(size);
      else if (isFirst) {
        if (!tmux.isInstalled()) send({ type: "no_tmux" });
        else if (await tmux.has(id)) await attach(size);
        else sendStopped();
      }
      return;
    }
    if (client === undefined && size !== undefined) await start(size);
  }

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      const bytes = bytesOf(data);
      // Behind the queue, so keys typed while the shell starts reach it.
      queue = queue.then(() => {
        if (client === undefined) return;
        onKeys(bytes.toString("utf8"));
        client.write(bytes);
      });
      return;
    }
    const message = parseMessage(data);
    if (message === undefined) return;
    queue = queue
      .then(() => onMessage(message))
      .catch((err: unknown) => {
        log.error({ err, id }, "shell failed");
        const reason = err instanceof Error ? err.message : String(err);
        send({ type: "failed", message: `The shell did not start: ${reason}` });
      });
  });
  ws.on("close", () => {
    // Behind the queue too: an attach may be on its way.
    queue = queue.then(() => client?.detach());
  });
  ws.on("error", (err) => log.debug({ err }, "shell socket error"));
}
