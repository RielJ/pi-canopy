/** Shells through a real server, a real socket and a real tmux on a socket of its own. */
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { ProjectIdSchema } from "@pi-canopy/shared/keys";
import {
  ProjectShellsResponseSchema,
  type Shell,
  ShellSchema,
} from "@pi-canopy/shared/shells/shell";
import {
  SHELL_CLOSE,
  type ShellClientMessage,
  type ShellServerMessage,
  ShellServerMessageSchema,
  shellSocketPath,
} from "@pi-canopy/shared/shells/shell-socket";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createShellsFeature } from "../feature";
import { createTmux, type Tmux } from "../tmux";

const PROJECT = ProjectIdSchema.parse("p-shells");
const PROXIED = { "x-forwarded-for": "100.64.0.2" };

/** The shells table refers to a project, which the settings feature makes in the real server. */
const seedProject = (folder: string): ServerFeature => ({
  name: "seed",
  routes({ store }) {
    store.db
      .prepare(
        `INSERT OR IGNORE INTO projects (id, path, name, base_branch, created_at, last_used_at, settings)
           VALUES (?, ?, 'shells', 'main', 0, 0, '{}')`,
      )
      .run(PROJECT, folder);
  },
});

type Client = {
  readonly ws: WebSocket;
  readonly messages: ShellServerMessage[];
  output(): string;
  readonly closed: Promise<number>;
  send(message: ShellClientMessage): void;
  type(keys: string): void;
};

describe.skipIf(Bun.which("tmux") === null)("shells", () => {
  let dir: string;
  let folder: string;
  let socket: string;
  let tmux: Tmux;
  let server: CanopyServer;
  let port: number;
  let cookie: string;
  const sockets: WebSocket[] = [];

  async function boot(used: Tmux = tmux): Promise<void> {
    server = await bootTestServer({
      dir,
      port: 0,
      trustedOrigins: [TEST_ORIGIN],
      features: [
        seedProject(folder),
        createShellsFeature({
          projectPath: (id) => (id === PROJECT ? folder : undefined),
          records: () => ({ getThread: () => undefined, getTree: () => undefined }),
          tmux: used,
          beatMs: 100,
        }),
      ],
    });
    ({ port } = await server.listen());
    ({ cookie } = await pair(server));
  }

  beforeEach(async () => {
    // Not the owner's shell, whose config is slow to load and prints what it likes.
    vi.stubEnv("SHELL", "/bin/sh");
    dir = await mkdtemp(join(tmpdir(), "core-shells-"));
    folder = await realpath(dir);
    socket = `canopy-test-${randomUUID().slice(0, 8)}`;
    tmux = createTmux({ socket });
    await boot();
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server.close();
    Bun.spawnSync(["tmux", "-L", socket, "kill-server"], { stderr: "ignore" });
    // tmux leaves its socket file behind.
    await rm(`/tmp/tmux-${process.getuid?.()}/${socket}`, { force: true });
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  function api(path: string, init: { method?: string; body?: unknown; headers?: object } = {}) {
    return fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: init.method ?? "GET",
      headers: {
        cookie,
        origin: `http://127.0.0.1:${port}`,
        "content-type": "application/json",
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  }

  async function createShell(): Promise<Shell> {
    const response = await api(`/projects/${PROJECT}/shells`, {
      method: "POST",
      body: { requestId: randomUUID() },
    });
    return ShellSchema.parse(await response.json());
  }

  async function listShells(): Promise<readonly Shell[]> {
    const response = await api(`/projects/${PROJECT}/shells`);
    return ProjectShellsResponseSchema.parse(await response.json()).shells;
  }

  async function connect(shell: Shell, headers: Record<string, string> = {}): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${shellSocketPath(shell.id)}`, {
      headers: { origin: `http://127.0.0.1:${port}`, cookie, ...headers },
    });
    sockets.push(ws);
    const messages: ShellServerMessage[] = [];
    let output = "";
    ws.on("message", (data, isBinary) => {
      if (isBinary) output += data.toString("utf8");
      else messages.push(ShellServerMessageSchema.parse(JSON.parse(data.toString("utf8"))));
    });
    const closed = new Promise<number>((resolve) => ws.once("close", resolve));
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return {
      ws,
      messages,
      closed,
      output: () => output,
      send: (message) => ws.send(JSON.stringify(message)),
      type: (keys) => ws.send(Buffer.from(keys)),
    };
  }

  /** Attached and past its prompt: the shell has run a command. */
  async function started(shell: Shell): Promise<Client> {
    const client = await connect(shell);
    client.send({ type: "size", cols: 90, rows: 24 });
    client.send({ type: "start" });
    client.type("echo rea''dy\r");
    await expect.poll(client.output, { timeout: 8_000 }).toContain("ready");
    return client;
  }

  it("starts nothing until asked, then runs in the project folder (SH-1, SH-2)", async () => {
    const shell = await createShell();
    expect(shell.state).toEqual({ kind: "not_started" });
    const client = await connect(shell);
    client.send({ type: "size", cols: 90, rows: 24 });
    await expect.poll(() => client.messages).toEqual([{ type: "not_started" }]);
    expect((await tmux.panes()).size).toBe(0);

    client.send({ type: "start" });
    client.type("pwd; stty size\r");
    await expect.poll(client.output, { timeout: 8_000 }).toContain(folder);
    await expect.poll(client.output).toContain("24 90");
  });

  it("goes on through a canopy restart, with its output (SH-3)", async () => {
    const shell = await createShell();
    const before = await started(shell);
    before.type("for i in $(seq 1 60); do echo line-$i; done; sleep 60\r");
    await expect.poll(before.output).toContain("line-60");
    await server.close();
    expect(await before.closed).toBe(1001);

    await boot();
    await expect
      .poll(async () => (await listShells()).map(({ state }) => state))
      .toEqual([{ kind: "running", command: "sleep 60" }]);
    const after = await connect(shell);
    after.send({ type: "size", cols: 90, rows: 24 });
    // line-5 scrolled off a 24-row screen: it can only come from the history.
    await expect.poll(after.output).toMatch(/line-5\r?\n/);
    expect(after.messages).toEqual([{ type: "attached" }]);
  });

  it("is gone once its shell exits, and on Close shell", async () => {
    const exited = await createShell();
    const client = await started(exited);
    client.type("exit\r");
    expect(await client.closed).toBe(SHELL_CLOSE.ended);

    const closed = await createShell();
    const other = await started(closed);
    await api(`/shells/${closed.id}/close`, { method: "POST", body: { requestId: randomUUID() } });
    expect(await other.closed).toBe(SHELL_CLOSE.ended);
    expect(await listShells()).toEqual([]);
    expect((await tmux.panes()).size).toBe(0);
  });

  it("refuses a device without shell access, and starts nothing for it (SH-7)", async () => {
    const shell = await createShell();
    const phone = await connect(shell, PROXIED);
    expect(await phone.closed).toBe(SHELL_CLOSE.notAllowed);

    const response = await api(`/projects/${PROJECT}/shells`, {
      method: "POST",
      body: { requestId: randomUUID() },
      headers: PROXIED,
    });
    expect(response.status).toBe(403);
    expect(ApiErrorSchema.parse(await response.json()).error.code).toBe("shells_off");
    expect(await listShells()).toHaveLength(1);
  });

  it("closes an open shell when its device is signed out, and leaves it running (SH-7)", async () => {
    const shell = await createShell();
    const client = await started(shell);
    const response = await api("/auth/sign-out", { method: "POST", body: {} });
    expect(response.status).toBe(200);
    expect(await client.closed).toBe(4401);
    expect(await tmux.has(shell.id)).toBe(true);
  });

  it("says when tmux is missing (SH-8)", async () => {
    await server.close();
    await boot(createTmux({ socket, find: () => undefined }));
    const client = await connect(await createShell());
    client.send({ type: "size", cols: 90, rows: 24 });
    await expect.poll(() => client.messages).toEqual([{ type: "no_tmux" }]);
  });
});
