/**
 * Shells (sessions spec §5.8): real terminals in tmux, shown in the browser over a socket of their
 * own. Every write and every socket needs shell access (SH-7), which is checked again while the
 * socket is open. Closing canopy leaves the shells running (SH-3).
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { ProjectId, ThreadId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Shell, ShellId, ShellState } from "@pi-canopy/shared/shells/shell";
import { SHELL_CLOSE, shellIdInPath } from "@pi-canopy/shared/shells/shell-socket";
import { WS_CLOSE } from "@pi-canopy/shared/sync/sync";
import type { Logger } from "pino";
import { type WebSocket, WebSocketServer } from "ws";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { CanopyAuth } from "@/features/auth/create-auth";
import { mayOpenShells, requireShellAccess } from "@/features/auth/shell-access/feature";
import { isLocalCaller } from "@/features/auth/shell-access/local-caller";
import {
  decideUpgrade,
  headersOf,
  pathOf,
  refuseUpgrade,
  WS_COMPRESSION,
} from "@/features/sync/upgrade";
import type { ThreadRecords } from "@/features/trees/records/thread-records";
import { folderOwner } from "@/features/trees/sessions/node-folders";
import { endsWith } from "./ends-with";
import { foregroundCommand, type Process, readProcesses } from "./processes";
import { connectShell } from "./shell-connection";
import { createShellRecords, type ShellRecord, type ShellRecords } from "./shell-records";
import { hasTextAfter, sleepQuietShells } from "./sleep";
import { shellProgram, type Tmux, type TmuxPane } from "./tmux";

/** Also how long a revoked device keeps an open shell. */
const DEFAULT_BEAT_MS = 5_000;
/** SH-5. */
const DEFAULT_SLEEP_AFTER_MS = 10 * 60_000;
const DEFAULT_SLEEP_CHECK_MS = 30_000;
/** A paste arrives in one frame. */
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

type Client = {
  readonly ws: WebSocket;
  readonly shellId: ShellId;
  /** The device: its session's id. */
  readonly sessionId: string;
  readonly local: boolean;
  /** The upgrade request's headers, to check the session again. */
  readonly headers: Headers;
  alive: boolean;
};

export type ShellsFeature = ServerFeature & {
  /** Closes the sockets of devices that may no longer open shells. */
  recheckAccess(): void;
  /** Ends every shell of a removed project. */
  closeProject(projectId: ProjectId): void;
  /** Whether a shell is open in the folder, running or not. */
  isOpenIn(folder: string): boolean;
  /** Ends the shells of a folder that is about to be removed. */
  closeFolder(folder: string): Promise<void>;
};

export function createShellsFeature({
  projectPath,
  records: recordsOf,
  tmux,
  beatMs = DEFAULT_BEAT_MS,
  sleepAfterMs = DEFAULT_SLEEP_AFTER_MS,
  sleepCheckMs = DEFAULT_SLEEP_CHECK_MS,
}: {
  /** Undefined for an unknown or removed project. */
  projectPath: (projectId: ProjectId) => string | undefined;
  /** The trees feature's records; asked per request. */
  records: () => Pick<ThreadRecords, "getThread" | "getTree">;
  tmux: Tmux;
  beatMs?: number;
  sleepAfterMs?: number;
  sleepCheckMs?: number;
}): ShellsFeature {
  const clients = new Set<Client>();
  /** Shells with a command typed at the prompt and not sent. */
  const withText = new Set<ShellId>();
  let shells: ShellRecords | undefined;
  let recheck: (() => void) | undefined;
  let stop: (() => void) | undefined;

  const opened = (): ShellRecords => {
    if (shells === undefined) throw new Error("shells are used before their routes are registered");
    return shells;
  };

  /** The folder the session or agent works in, else the project's. */
  function folderFor(projectId: ProjectId, threadId: ThreadId | undefined): string {
    const project = projectPath(projectId);
    if (project === undefined) throw notFound("No such project.");
    if (threadId === undefined) return project;
    const records = recordsOf();
    const thread = records.getThread(threadId);
    if (thread === undefined || records.getTree(thread.treeId)?.projectId !== projectId) {
      throw notFound("No such session in this project.");
    }
    return folderOwner(thread, records)?.worktreePath ?? project;
  }

  function stateOf(shell: ShellRecord, { panes, processes, sleptAt }: Running): ShellState {
    const pane = panes.get(shell.id);
    if (pane === undefined) {
      return { kind: sleptAt.has(shell.id) ? "asleep" : "not_started" };
    }
    const command = foregroundCommand(processes, pane.pid);
    return command === undefined ? { kind: "idle" } : { kind: "running", command };
  }

  const view = (shell: ShellRecord, running: Running): Shell => ({
    ...shell,
    endsWith: endsWith({ shell, getThread: (id) => recordsOf().getThread(id) }),
    program: shellProgram(),
    state: stateOf(shell, running),
    attachCommand: tmux.attachCommand(shell.id),
  });

  type Running = {
    readonly panes: ReadonlyMap<string, TmuxPane>;
    readonly processes: ReadonlyMap<number, Process>;
    readonly sleptAt: ReadonlyMap<string, number>;
  };
  async function readTmux(): Promise<Omit<Running, "sleptAt">> {
    const panes = await tmux.panes();
    return { panes, processes: panes.size === 0 ? new Map() : await readProcesses() };
  }
  async function readRunning(projectId: ProjectId): Promise<Running> {
    return { ...(await readTmux()), sleptAt: opened().sleptAt(projectId) };
  }

  /** The shell is gone, whether it ended by itself or was closed. */
  function forget(id: ShellId): void {
    opened().remove(id);
    withText.delete(id);
    for (const { ws, shellId } of clients) {
      if (shellId === id) ws.close(SHELL_CLOSE.ended, "shell ended");
    }
  }

  async function end(id: ShellId): Promise<void> {
    await tmux.kill(id);
    forget(id);
  }

  /** A failed kill leaves only a tmux session, which `tmux -L pi-canopy ls` shows. */
  async function endAll(ended: readonly ShellRecord[]): Promise<void> {
    await Promise.all(ended.map(({ id }) => end(id).catch(() => forget(id))));
  }

  async function checkAccess({ client, auth }: { client: Client; auth: CanopyAuth }) {
    const session = await auth.api.getSession({
      headers: client.headers,
      query: { disableRefresh: true },
    });
    if (session === null) client.ws.close(WS_CLOSE.unauthorized, "session expired or revoked");
    else if (!mayOpenShells({ local: client.local, session })) {
      client.ws.close(SHELL_CLOSE.notAllowed, "shells are off on this device");
    }
  }

  return {
    name: "shells",

    recheckAccess: () => recheck?.(),

    closeProject: (projectId) => void endAll(opened().ofProject(projectId)),

    isOpenIn: (folder) => opened().inFolder(folder).length > 0,

    closeFolder: (folder) => endAll(opened().inFolder(folder)),

    routes({ api, store, log }) {
      const records = createShellRecords({ store });
      shells = records;

      const existing = (id: ShellId): ShellRecord => {
        const shell = records.get(id);
        if (shell === undefined) throw notFound("That shell is closed.");
        return shell;
      };

      registerRoute<typeof contractRoutes.projectShells, ApiEnv>(
        api,
        contractRoutes.projectShells,
        async ({ params }) => {
          const found = records.ofProject(params.id);
          if (found.length === 0) return { shells: [] };
          const running = await readRunning(params.id);
          return { shells: found.map((shell) => view(shell, running)) };
        },
      );

      registerRoute<typeof contractRoutes.shellsByDevice, ApiEnv>(
        api,
        contractRoutes.shellsByDevice,
        () => {
          const open = new Map<string, Set<ShellId>>();
          for (const { sessionId, shellId } of clients) {
            open.set(sessionId, (open.get(sessionId) ?? new Set()).add(shellId));
          }
          return { counts: Object.fromEntries([...open].map(([id, ids]) => [id, ids.size])) };
        },
      );

      registerRoute<typeof contractRoutes.createShell, ApiEnv>(
        api,
        contractRoutes.createShell,
        async ({ params, body, context }) => {
          requireShellAccess(context);
          const { requestId, threadId } = body;
          const folder = folderFor(params.id, threadId);
          const shell = records.create({
            requestId,
            projectId: params.id,
            threadId: threadId ?? null,
            folder,
          });
          return view(shell, await readRunning(params.id));
        },
      );

      registerRoute<typeof contractRoutes.renameShell, ApiEnv>(
        api,
        contractRoutes.renameShell,
        async ({ params, body, context }) => {
          requireShellAccess(context);
          const { projectId } = existing(params.shellId);
          records.rename(params.shellId, body.title);
          return view(existing(params.shellId), await readRunning(projectId));
        },
      );

      registerRoute<typeof contractRoutes.closeShell, ApiEnv>(
        api,
        contractRoutes.closeShell,
        async ({ params, context }) => {
          requireShellAccess(context);
          await end(existing(params.shellId).id);
          log.info({ id: params.shellId }, "shell closed");
          return { ok: true as const };
        },
      );
    },

    listening({ server, auth, network, log }) {
      const allowedHosts = new Set(network.allowedHosts);
      const trustedOrigins = new Set(network.trustedOrigins);
      const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_PAYLOAD_BYTES,
        perMessageDeflate: WS_COMPRESSION,
      });

      const checkAll = (): void => {
        for (const client of clients) {
          // A failed check (the auth database is busy) keeps the socket; the next beat retries.
          checkAccess({ client, auth }).catch((err: unknown) => {
            log.warn({ err }, "shell access check failed");
          });
        }
      };
      recheck = checkAll;

      async function upgrade(input: {
        id: string;
        req: IncomingMessage;
        socket: Duplex;
        head: Buffer;
      }): Promise<void> {
        const { id, req, socket, head } = input;
        const decision = await decideUpgrade({ req, auth, allowedHosts, trustedOrigins });
        if (decision.kind === "refuse") return refuseUpgrade(socket, decision);
        const headers = headersOf(req);
        const local = isLocalCaller({ remoteAddress: req.socket.remoteAddress, headers });
        const isAllowed = mayOpenShells({ local, session: decision.session });
        const shell = opened().get(id);
        wss.handleUpgrade(req, socket, head, (ws) => {
          // A browser cannot read a refused upgrade, so these two are close codes instead.
          if (!isAllowed) return ws.close(SHELL_CLOSE.notAllowed, "shells are off on this device");
          if (shell === undefined) return ws.close(SHELL_CLOSE.ended, "no such shell");
          accept({ ws, shell, sessionId: decision.session.session.id, local, headers });
        });
      }

      function accept({
        ws,
        shell,
        sessionId,
        local,
        headers,
      }: Pick<Client, "ws" | "sessionId" | "local" | "headers"> & { shell: ShellRecord }): void {
        const client: Client = { ws, shellId: shell.id, sessionId, local, headers, alive: true };
        clients.add(client);
        ws.on("pong", () => {
          client.alive = true;
        });
        ws.on("close", () => clients.delete(client));
        connectShell({
          ws,
          shell,
          tmux,
          savedScreen: () => opened().screen(shell.id),
          onStarted: () => {
            opened().dropScreen(shell.id);
            withText.delete(shell.id);
            log.info({ id: shell.id, folder: shell.folder }, "shell started");
          },
          onKeys: (keys) => {
            if (hasTextAfter(keys, withText.has(shell.id))) withText.add(shell.id);
            else withText.delete(shell.id);
          },
          onEnded: () => forget(shell.id),
          log: log.child({ shell: shell.id }) satisfies Logger,
        });
      }

      const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
        const id = shellIdInPath(pathOf(req.url) ?? "");
        if (id === undefined) return;
        socket.on("error", (err) => log.debug({ err }, "upgrade socket error"));
        upgrade({ id, req, socket, head }).catch((err: unknown) => {
          log.error({ err }, "shell upgrade failed");
          socket.destroy();
        });
      };
      server.on("upgrade", onUpgrade);

      const beat = setInterval(() => {
        for (const client of clients) {
          if (!client.alive) {
            client.ws.terminate();
            continue;
          }
          client.alive = false;
          client.ws.ping();
        }
        checkAll();
      }, beatMs);
      beat.unref();

      let isChecking = false;
      const sleepCheck = setInterval(() => {
        if (isChecking) return;
        isChecking = true;
        readTmux()
          .then((running) =>
            sleepQuietShells({
              running,
              records: opened(),
              tmux,
              afterMs: sleepAfterMs,
              hasText: (id) => withText.has(id),
            }),
          )
          .then((ids) => {
            if (ids.length > 0) log.info({ ids }, "shells fell asleep");
          })
          .catch((err: unknown) => log.warn({ err }, "shell sleep check failed"))
          .finally(() => {
            isChecking = false;
          });
      }, sleepCheckMs);
      sleepCheck.unref();

      stop = () => {
        server.off("upgrade", onUpgrade);
        clearInterval(beat);
        clearInterval(sleepCheck);
        for (const { ws } of clients) {
          ws.close(WS_CLOSE.goingAway, "server shutting down");
          // The HTTP server waits for its sockets; a browser that is gone never answers a close.
          setTimeout(() => ws.terminate(), 1_000).unref();
        }
        wss.close();
      };
    },

    close: () => stop?.(),
  };
}

function notFound(message: string): ApiRouteError {
  return new ApiRouteError({ status: 404, code: "not_found", message });
}
