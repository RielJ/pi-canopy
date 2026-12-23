import { type Shell, ShellIdSchema } from "@pi-canopy/shared/shells/shell";
import {
  SHELL_CLOSE,
  ShellClientMessageSchema,
  type ShellServerMessage,
  shellSocketPath,
} from "@pi-canopy/shared/shells/shell-socket";
import { type AnyHandler, ws } from "msw";
import { mockContractRoute, mockError } from "./mock-route";

export interface ShellsMockState {
  shells: Shell[];
}

export function shellsMockState({ shells }: { shells?: Shell[] }): ShellsMockState {
  return { shells: structuredClone(shells ?? []) };
}

const PROMPT = "\x1b[36m~/pi-canopy\x1b[0m on main\r\n\x1b[32m❯\x1b[0m ";

const noShell = () =>
  mockError({ status: 404, code: "not_found", message: "That shell is closed." });

/** The shell routes, and a socket whose shell echoes what is typed and runs nothing. */
export function shellsHandlers({
  state,
  socketOrigin,
  mayOpen,
  folderOf,
}: {
  state: ShellsMockState;
  /** `ws://host`. */
  socketOrigin: string;
  mayOpen: () => boolean;
  folderOf: (threadId: string | undefined) => string;
}): AnyHandler[] {
  const off = () =>
    mockError({
      status: 403,
      code: "shells_off",
      message: "Shells are off on this device.",
    });
  const find = (id: string) => state.shells.find((shell) => shell.id === id);
  const sockets = ws.link(
    `${socketOrigin}${shellSocketPath(ShellIdSchema.parse("x")).slice(0, -1)}*`,
  );
  return [
    mockContractRoute("projectShells", ({ params }) => ({
      shells: state.shells.filter((shell) => shell.projectId === params.id),
    })),
    mockContractRoute("createShell", ({ params, body }) => {
      if (!mayOpen()) return off();
      const id = ShellIdSchema.parse(`shell-${state.shells.length + 1}`);
      const shell: Shell = {
        id,
        projectId: params.id,
        threadId: body.threadId ?? null,
        title: null,
        program: "zsh",
        folder: folderOf(body.threadId),
        endsWith: body.threadId === undefined ? [] : [body.threadId],
        state: { kind: "not_started" },
        attachCommand: `tmux -L pi-canopy attach -t ${id}`,
      };
      state.shells.push(shell);
      return shell;
    }),
    mockContractRoute("renameShell", ({ params, body }) => {
      if (!mayOpen()) return off();
      const shell = find(params.shellId);
      if (shell === undefined) return noShell();
      shell.title = body.title;
      return shell;
    }),
    mockContractRoute("closeShell", ({ params }) => {
      if (!mayOpen()) return off();
      state.shells = state.shells.filter((shell) => shell.id !== params.shellId);
      return { ok: true };
    }),
    sockets.addEventListener("connection", ({ client }) => {
      const shell = find(client.url.pathname.split("/").at(-1) ?? "");
      if (shell === undefined || !mayOpen()) {
        client.close(shell === undefined ? SHELL_CLOSE.ended : SHELL_CLOSE.notAllowed);
        return;
      }
      const send = (message: ShellServerMessage) => client.send(JSON.stringify(message));
      const print = (text: string) => client.send(new TextEncoder().encode(text).buffer);
      let isFirstSize = true;
      const attach = () => {
        send({ type: "attached" });
        print(PROMPT);
      };
      client.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") {
          void new Response(data)
            .text()
            .then((keys) => print(keys.replaceAll("\r", `\r\n${PROMPT}`)));
          return;
        }
        const message = ShellClientMessageSchema.parse(JSON.parse(data));
        if (message.type === "start") {
          shell.state = { kind: "idle" };
          attach();
        } else if (isFirstSize) {
          isFirstSize = false;
          if (shell.state.kind === "not_started") send({ type: "not_started" });
          else if (shell.state.kind === "asleep") {
            send({ type: "asleep" });
            print(
              `${PROMPT}git status --short\r\n M src/auth.ts\r\n\r\n\x1b[90m── zsh slept 2h ago. Press any key for a new shell in the same folder. ──\x1b[0m\r\n\r\n`,
            );
          } else attach();
        }
      });
    }),
  ];
}
