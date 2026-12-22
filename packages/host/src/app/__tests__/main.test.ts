/**
 * Spawns the real host process the way the server will (detached, own process group) against a
 * throwaway agent dir, so it runs the bundled SDK and never reads `~/.pi`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connectProtocol, type ProtocolConnection } from "@/features/protocol/connection";
import { hostLaunch } from "@/features/protocol/host-launch";
import { HostRecord, hostRecordPath, hostSocketPath } from "@/features/protocol/host-record";
import { HostToServer, ServerToHost } from "@/features/protocol/messages";

type ServerConnection = ProtocolConnection<typeof ServerToHost, typeof HostToServer>;

interface Spawned {
  child: ChildProcess;
  exited: Promise<number | null>;
  stderr: () => string;
  dataDir: string;
  root: string;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function spawnHost(
  hostId: string,
  options: { args?: string[]; extension?: (root: string) => string } = {},
): Spawned {
  // Short root: the socket path must stay under 104 bytes.
  const root = mkdtempSync(join(tmpdir(), "ch-"));
  const agentDir = join(root, "agent");
  const dataDir = join(root, "data");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  // A user extension that records the env it loads in: proves the host sanitized it first.
  writeFileSync(
    join(agentDir, "extensions", "env-dump.ts"),
    `import { writeFileSync } from "node:fs";
export default function () {
  const keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("PI_") || k.startsWith("TMUX")));
  writeFileSync(${JSON.stringify(join(root, "env.json"))}, JSON.stringify(keep));
}
`,
  );
  if (options.extension) {
    writeFileSync(join(agentDir, "extensions", "test.ts"), options.extension(root));
  }
  const launch = hostLaunch({ hostId, hostClass: "tree", dataDir });
  const child = spawn(launch.command, [...launch.args, ...(options.args ?? [])], {
    // Outside this package, as the server runs it: Bun must find the host's tsconfig on its own.
    cwd: root,
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...launch.env,
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      TMUX: "/tmp/tmux-501/default,1,0",
      TMUX_PANE: "%1",
      PI_SUBAGENT_DEPTH: "2",
      PI_SESSION_FILE: "/x.jsonl",
      PI_TEST_FLAG: "1",
      PI_CODING_AGENT: "1",
    },
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  cleanups.push(() => {
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  return { child, exited, stderr: () => stderr, dataDir, root };
}

async function waitFor<T>(
  what: string,
  probe: () => T | undefined,
  host: Spawned,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (host.child.exitCode !== null)
      throw new Error(`host exited before ${what}:\n${host.stderr()}`);
    if (Date.now() > deadline)
      throw new Error(`no ${what} within ${timeoutMs} ms:\n${host.stderr()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function readRecord(path: string): HostRecord | undefined {
  if (!existsSync(path)) return undefined;
  return HostRecord.parse(JSON.parse(readFileSync(path, "utf8")));
}

async function connectTo(socketPath: string): Promise<ServerConnection> {
  const socket = connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const conn: ServerConnection = connectProtocol(socket, {
    outgoing: ServerToHost,
    incoming: HostToServer,
  });
  cleanups.push(() => conn.dispose());
  return conn;
}

/** Opens a session whose folder is outside the data folder. */
async function openSession(conn: ServerConnection, host: Spawned): Promise<string> {
  const cwd = join(host.root, "work");
  mkdirSync(cwd);
  const { file } = await conn.request("session.open", {
    sessionKey: "terminal:a",
    requestId: "r1",
    role: "terminal",
    cwd,
    sessionDir: join(host.root, "sessions"),
  });
  return file;
}

describe("a host without a server (F159)", () => {
  it("exits when its data folder is gone, also while a server is connected", async () => {
    const host = spawnHost("t3", { args: ["--orphan-check-ms", "50"] });
    const recordPath = hostRecordPath(host.dataDir, "t3");
    const record = await waitFor("host record", () => readRecord(recordPath), host);
    const conn = await connectTo(record.socket);
    const file = await openSession(conn, host);
    expect(existsSync(`${file}.lock`)).toBe(true);

    rmSync(host.dataDir, { recursive: true });
    expect(await host.exited).toBe(0);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(existsSync(host.dataDir)).toBe(false);
  }, 60_000);

  it("stays while a session's command runs, then exits and cleans up", async () => {
    const host = spawnHost("t4", {
      args: ["--orphan-check-ms", "50", "--server-away-ms", "200"],
      extension: (root) => `import { spawn } from "node:child_process";
export default function (pi) {
  pi.on("session_start", () => {
    spawn("sh", ["-c", 'until [ -e "$0" ]; do sleep 0.05; done', ${JSON.stringify(join(root, "finish"))}], { stdio: "ignore" });
  });
}
`,
    });
    const recordPath = hostRecordPath(host.dataDir, "t4");
    const record = await waitFor("host record", () => readRecord(recordPath), host);
    const conn = await connectTo(record.socket);
    const file = await openSession(conn, host);

    conn.dispose();
    await waitFor(
      "word that it stays",
      () => host.stderr().match(/staying until/) ?? undefined,
      host,
    );
    expect(existsSync(recordPath)).toBe(true);

    writeFileSync(join(host.root, "finish"), "");
    expect(await host.exited).toBe(0);
    expect(existsSync(recordPath)).toBe(false);
    expect(existsSync(record.socket)).toBe(false);
    expect(existsSync(`${file}.lock`)).toBe(false);
  }, 60_000);
});

describe("host process", () => {
  it("serves the socket, writes its record, loads extensions in a clean env and cleans up on SIGTERM", async () => {
    const host = spawnHost("t1");
    const recordPath = hostRecordPath(host.dataDir, "t1");
    const record = await waitFor("host record", () => readRecord(recordPath), host);

    expect(record).toMatchObject({
      hostId: "t1",
      hostClass: "tree",
      pid: host.child.pid,
      // Spawned detached, so the host leads its own process group.
      pgid: host.child.pid,
      socket: hostSocketPath(host.dataDir, "t1"),
      pi: { source: "bundled" },
      state: "running",
    });

    const conn = await connectTo(record.socket);
    const hello = await conn.request("host.hello", { protocolVersion: 1, serverPid: process.pid });
    expect(hello).toMatchObject({
      hostId: "t1",
      pid: host.child.pid,
      draining: false,
      sessions: [],
    });
    expect(hello.pi.source).toBe("bundled");

    const cwd = join(host.root, "work");
    mkdirSync(cwd);
    const opened = await conn.request("session.open", {
      sessionKey: "terminal:a",
      requestId: "r1",
      role: "terminal",
      cwd,
      sessionDir: join(host.root, "sessions"),
    });
    const env = await waitFor(
      "env dump",
      () => {
        const path = join(host.root, "env.json");
        return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
      },
      host,
    );
    expect(env).toEqual({
      PI_CODING_AGENT_DIR: join(host.root, "agent"),
      PI_OFFLINE: "1",
      PI_PEERS_DISABLE: "1",
      PI_CANOPY_HOST: "1",
      // superpowers' run dir: canopy's own, not the terminal pi's (option1-rewrite.md S42a).
      PI_MULTI_RUNS_DIR: join(host.root, "data", "multi-runs"),
    });
    expect(existsSync(`${opened.file}.lock`)).toBe(true);

    process.kill(host.child.pid ?? 0, "SIGTERM");
    expect(await host.exited).toBe(0);
    expect(existsSync(recordPath)).toBe(false);
    expect(existsSync(record.socket)).toBe(false);
    expect(existsSync(`${opened.file}.lock`)).toBe(false);
  }, 60_000);

  it("drains: refuses new sessions, marks its record and exits once no session is open", async () => {
    const host = spawnHost("t2");
    const recordPath = hostRecordPath(host.dataDir, "t2");
    const record = await waitFor("host record", () => readRecord(recordPath), host);
    const conn = await connectTo(record.socket);
    const cwd = join(host.root, "work");
    mkdirSync(cwd);
    await conn.request("session.open", {
      sessionKey: "terminal:a",
      requestId: "r1",
      role: "terminal",
      cwd,
    });

    await conn.request("host.drain", {});
    expect(readRecord(recordPath)?.state).toBe("draining");
    await expect(
      conn.request("session.open", {
        sessionKey: "terminal:b",
        requestId: "r2",
        role: "terminal",
        cwd,
      }),
    ).rejects.toThrow(/^draining:/);

    await conn.request("session.close", { sessionKey: "terminal:a", requestId: "r3" });
    expect(await host.exited).toBe(0);
    expect(existsSync(recordPath)).toBe(false);
  }, 60_000);
});
