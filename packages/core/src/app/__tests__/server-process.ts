/**
 * The real server (`main.ts`, so `run-server.ts`'s composition) as a process of its own, on real pi
 * hosts with a scripted model. Everything it writes is in a temp `HOME`, and it listens on a free
 * loopback port.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostsDir } from "@pi-canopy/host/protocol/host-record";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { vi } from "vitest";
import { z } from "zod";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { installScriptedPi } from "../scripted-home";
import { COMMAND_SCRIPT } from "./server-process-extension";

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
const EXTENSION = fileURLToPath(new URL("./server-process-extension.ts", import.meta.url));

const PairLine = z.object({ msg: z.literal("pair a device"), pairUrl: z.string() });
const HostPid = z.object({ pid: z.int().positive() });

export const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 30_000, interval: 50 });

export type ServerProcess = Awaited<ReturnType<typeof createServerProcess>>;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Processes with `text` in their command line: a host that is still starting has no record yet. */
const pidsOf = (text: string): number[] =>
  spawnSync("pgrep", ["-f", text], { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean)
    .map(Number);

export async function createServerProcess() {
  const home = await tempDir("canopy-proc-");
  const dataDir = join(home, "data");
  const signals = join(home, "signals");
  await mkdir(signals);
  writeFileSync(join(signals, "command.sh"), COMMAND_SCRIPT);
  const repo = await createTempRepo(join(home, "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  const agentDir = installScriptedPi(home);
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(EXTENSION)};\n`,
  );
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;

  let child: ChildProcess | undefined;
  let output = "";
  let token = "";

  async function pairDevice(): Promise<string> {
    const url = await eventually(() => {
      if (child?.exitCode !== null) throw new Error(`the server exited:\n${output}`);
      for (const line of output.split("\n")) {
        if (!line.includes('"pair a device"')) continue;
        return PairLine.parse(JSON.parse(line)).pairUrl;
      }
      throw new Error(`no pairing link yet:\n${output}`);
    });
    const ott = new URLSearchParams(new URL(url).hash.slice(1)).get("ott");
    const res = await fetch(`${origin}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ token: ott }),
    });
    const session = res.headers.get("set-auth-token");
    if (session === null) throw new Error(`pairing failed: ${res.status}`);
    return session;
  }

  /** Starts the server and pairs with it. */
  async function start(): Promise<void> {
    output = "";
    const { PI_CANOPY_LIVE: _live, ...env } = process.env;
    child = spawn(process.execPath, [MAIN], {
      cwd: home,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...env,
        HOME: home,
        PI_CANOPY_DATA_DIR: dataDir,
        PI_CANOPY_PORT: String(port),
        PI_CANOPY_SUPERVISED: "1",
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        SERVER_PROCESS_DIR: signals,
      },
    });
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    }
    token = await pairDevice();
  }

  /** Sends `signal` and returns the exit code once the process is gone. */
  async function stop(signal: "SIGUSR2" | "SIGTERM"): Promise<number | null> {
    const running = child;
    if (running === undefined || running.exitCode !== null) throw new Error("no server runs");
    const exited = new Promise<number | null>((resolve) => running.once("exit", resolve));
    running.kill(signal);
    return exited;
  }

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${origin}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return JSON.parse(text);
  }

  /** The pids of the hosts that have a record and run. */
  function hostPids(): number[] {
    const dir = hostsDir(join(dataDir, "pi"));
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => HostPid.parse(JSON.parse(readFileSync(join(dir, name), "utf8"))).pid)
      .filter(isAlive);
  }

  return {
    start,
    stop,
    call,
    hostPids,
    output: () => output,
    /** Lines of a file the model or its command writes. */
    signalLines: (name: string): string[] => {
      const file = join(signals, name);
      return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    },
    finishCommand: () => writeFileSync(join(signals, "finish"), ""),
    /** A project on the temp repo and a tree in it whose first message is `message`. */
    async startTree(message: string): Promise<{ headId: string; projectId: string }> {
      const { project } = ProjectResponseSchema.parse(
        await call("POST", "/projects", { requestId: "project", path: repo.path }),
      );
      const { tree } = CreateTreeResponseSchema.parse(
        await call("POST", "/roots", {
          requestId: "root",
          repoPath: repo.path,
          title: "The tree",
          message,
        }),
      );
      return { headId: tree.id, projectId: project.id };
    },
    /** The head's transcript rows, as text. */
    rowsText: async (threadId: string): Promise<string> =>
      JSON.stringify(await call("GET", `/threads/${threadId}/rows`)),
    async dispose(): Promise<void> {
      if (child !== undefined && child.exitCode === null) await stop("SIGTERM");
      // The home's name is unique, so only this server's hosts match.
      await eventually(() => {
        const pids = pidsOf(home);
        for (const pid of pids) if (isAlive(pid)) process.kill(pid, "SIGTERM");
        if (pids.length > 0) throw new Error("a host still runs");
      });
      await removeDir(home);
    },
  };
}
