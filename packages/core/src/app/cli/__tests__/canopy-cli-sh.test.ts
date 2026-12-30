/**
 * `scripts/canopy-cli.sh` against a real core server on a temp data dir and a free port. The server
 * runs the trees feature on the fake harness, so `send` starts no model run. The script mints its
 * own token with `bun src/app/main.ts pair` (the CLI of this package) on the same temp folders.
 */
import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { ListChatsResponseSchema } from "@pi-canopy/shared/threads/thread-routes";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureServerDirs, networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { acquireDataDirLock, type DataDirLock } from "@/app/data-dir-lock";
import { pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createProjectsFeature } from "@/features/projects/feature";
import { createTreeProjectResolver } from "@/features/projects/tree-project";
import { createSettingsFeature } from "@/features/settings/feature";
import { createTreesFeature } from "@/features/trees/feature";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";

const REPO_ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));
const SCRIPT = join(REPO_ROOT, "scripts", "canopy-cli.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;

const turn = (text: string): ScriptedTurn => ({ steps: [{ kind: "text", text }], usage: null });
const APPROVAL: ScriptedTurn = {
  steps: [
    { kind: "requireApproval" },
    { kind: "toolCall", name: "bash", toolKind: "shell", paths: [], args: {}, output: "" },
    { kind: "text", text: "Went on." },
  ],
  usage: null,
};
const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

describe.skipIf(!hasJq)("scripts/canopy-cli.sh", () => {
  let dir: string;
  let dataDir: string;
  let env: NodeJS.ProcessEnv;
  let server: CanopyServer;
  let lock: DataDirLock;
  let fake: FakeHarness;
  let headId: string;
  let records: ReturnType<ReturnType<typeof createTreesFeature>["parts"]>["records"];
  let shortId: string;
  let projectName: string;
  let repoDir: string;

  /** Run the script with the temp HOME and data dir; never the user's. */
  function canopy(...args: string[]) {
    return canopyWith({}, ...args);
  }

  function canopyWith(extra: NodeJS.ProcessEnv, ...args: string[]) {
    return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        "bash",
        [SCRIPT, ...args],
        { env: { ...env, ...extra }, timeout: 30_000 },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
          resolve({ code, stdout, stderr });
        },
      );
    });
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pi-canopy-cli-sh-"));
    const home = join(dir, "home");
    dataDir = join(dir, "data");
    const paths = serverPathsFor({
      dataDir,
      configDir: join(home, ".config", "pi-canopy"),
    });
    const port = await freePort();
    await ensureServerDirs(paths);
    await mkdir(paths.configDir, { recursive: true });
    await writeFile(paths.configJson, JSON.stringify({ port }));
    // `mint_token` runs `$data_dir/current/packages/core`: point it at this checkout.
    await symlink(REPO_ROOT, join(dataDir, "current"));
    env = {
      PATH: process.env["PATH"] ?? "",
      HOME: home,
      PI_CANOPY_DATA_DIR: dataDir,
      // `wait` and `watch` poll every 3 and 5 seconds for a user.
      PI_CANOPY_POLL_SECS: "0.5",
    };

    repoDir = await tempDir("pi-canopy-cli-sh-repo-");
    const repo = await createTempRepo(join(repoDir, "repo"));
    await repo.write("README.md", "one\n");
    repo.commit("first");
    fake = new FakeHarness();
    fake.script([turn("On it."), turn("Second reply."), APPROVAL, HELD]);
    const registry = createHarnessRegistry([{ harness: fake }]);
    await registry.checkHealth("pi");
    const settings = createSettingsFeature({
      defaultHarness: fake.id,
      piCheckBin: () => undefined,
    });
    const trees = createTreesFeature({
      registry,
      harness: fake.id,
      resolveProject: createTreeProjectResolver({ settings: () => settings.settings() }),
    });
    const projects = createProjectsFeature({ settings, trees, registry });
    server = await createServer({
      paths,
      network: networkConfigFor({ port, trustedOrigins: [TEST_ORIGIN] }),
      features: [settings, trees, projects],
      log: pino({ level: "silent" }),
      webDistDir: join(dir, "web-dist"),
    });
    records = trees.parts().records;
    await server.listen();
    // `server.json` is what the script reads to find the port.
    lock = await acquireDataDirLock({ dataDir, port, release: null });

    const { token } = await pair(server);
    const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          origin: TEST_ORIGIN,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return res.json();
    };
    const project = ProjectResponseSchema.parse(
      await call("POST", "/projects", { requestId: "project", path: repo.path }),
    ).project;
    projectName = project.name;
    const tree = CreateTreeResponseSchema.parse(
      await call("POST", "/roots", {
        requestId: "root",
        repoPath: repo.path,
        title: "Port it",
        message: "Hello",
      }),
    ).tree;
    headId = tree.id;
    const chat = ListChatsResponseSchema.parse(await call("GET", "/chats")).chats[0];
    if (chat === undefined) throw new Error("no chat");
    shortId = chat.shortId;
  }, 60_000);

  afterAll(async () => {
    await lock?.release();
    await server?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    if (repoDir !== undefined) await removeDir(repoDir);
  });

  it("trees: lists the tree with its project, node count and title", async () => {
    const { code, stdout, stderr } = await canopy("trees");
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout.trim().split("\n")).toEqual([
      [headId, projectName, "1 nodes", "Port it"].join("\t"),
    ]);
  });

  it("nodes: lists the nodes of a tree, by id and by short id", async () => {
    const byId = await canopy("nodes", headId);
    expect(byId.code).toBe(0);
    const [line] = byId.stdout.trim().split("\n");
    expect(line?.split("\t").slice(0, 4)).toEqual([headId, "#1", "HEAD", "head"]);
    expect(line).toMatch(/\tworked=(-|<1m)\t/);
    expect(line).toContain("parent=-");
    expect(line).toMatch(/\tPort it$/);
    expect((await canopy("nodes", shortId)).stdout).toBe(byId.stdout);
  });

  it("read: prints the node's status and its last reply, as text and as JSON", async () => {
    // `wait` returns once the first turn finished, then prints `read`.
    const waited = await canopy("wait", headId, "--timeout", "30");
    expect(waited.code).toBe(0);
    expect(waited.stdout).toContain("status: needs_you (turn_finished)");
    expect(waited.stdout).toContain("---\nOn it.");

    const read = await canopy("read", headId);
    expect(read.stdout).toMatch(
      /^\S+ Port it\nstatus: needs_you \(turn_finished\)\n---\nOn it\.\n$/,
    );

    const json = await canopy("--json", "read", headId, "--last", "5");
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.stdout);
    expect(parsed.thread.id).toBe(headId);
    expect(parsed.replies).toEqual(["On it."]);
  });

  it("an unknown node exits 1 with `no node` on stderr", async () => {
    const { code, stdout, stderr } = await canopy("read", "nope-123");
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toBe("canopy: no node 'nope-123'\n");
  });

  it("mints the token again when the server rejects the one it has", async () => {
    const tokenFile = join(dataDir, "cli-token");
    const first = await readFile(tokenFile, "utf8");
    await writeFile(tokenFile, "not-a-session-token\n", { mode: 0o600 });
    const { code, stdout, stderr } = await canopy("trees");
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toContain(headId);
    const second = await readFile(tokenFile, "utf8");
    expect(second).not.toBe("not-a-session-token\n");
    expect(second).not.toBe(first);
  });

  it("send: delivers the message and `--wait` prints the reply", async () => {
    const { code, stdout, stderr } = await canopy("send", headId, "Again please", "--wait");
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toContain("status: needs_you (turn_finished)");
    expect(stdout).toContain("---\nSecond reply.");
  });

  it("watch: reports a card once, and the node that finishes after its answer", async () => {
    const state = join(dir, "watch.json");
    const watch = () => canopy("watch", headId, "--state", state, "--timeout", "20");
    await canopy("send", headId, "Run it");
    const opened = await watch();
    expect({ code: opened.code, stderr: opened.stderr }).toEqual({ code: 0, stderr: "" });
    expect(opened.stdout).toContain("reply: approve | deny");
    const card = /^card (\S+)\tapproval\tPort it$/m.exec(opened.stdout)?.[1] ?? "none";

    // A node has the same token, and must not approve its own calls.
    const inside = await canopyWith({ PI_CANOPY_HOST: "1" }, "answer", headId, card, "approve");
    expect(inside.code).toBe(1);
    expect(inside.stderr).toContain("a canopy session cannot answer cards");
    const unclear = await canopy("answer", headId, card, "sure");
    expect({ code: unclear.code, stderr: unclear.stderr }).toEqual({
      code: 1,
      stderr: "canopy: reply approve or deny\n",
    });
    expect((await canopy("cards", headId)).stdout).toContain(card);

    expect((await canopy("answer", headId, card, "approve")).stdout).toBe(`answered ${card}\n`);
    const finished = await watch();
    expect(finished.stdout).toContain(`node ${headId}\tneeds_you (turn_finished)\tPort it`);
    expect(finished.stdout).not.toContain("card ");
    expect((await canopy("read", headId)).stdout).toContain("Went on.");
  }, 60_000);

  it("wait and watch: a node that waits for its command is busy until the command ends", async () => {
    const sessionId = records.getThread(headId)?.sessionId;
    if (!sessionId) throw new Error("no session");
    fake.setCommandAges({ sessionId, ages: [1000] });
    const [waited, watched] = await Promise.all([
      canopy("wait", headId, "--timeout", "1"),
      canopy("watch", headId, "--timeout", "1"),
    ]);
    expect(waited.stderr).toBe("canopy: timed out after 1s; still waiting_on_command\n");
    expect(watched.stdout).not.toContain(headId);
    fake.setCommandAges({ sessionId, ages: [] });
    const ended = await canopy("wait", headId, "--timeout", "20");
    expect(ended.stdout).toContain("status: needs_you (turn_finished)");
  }, 40_000);

  it("wait: a node canopy starts later is not finished; one the user must start is", async () => {
    const child = { treeId: headId, parentId: headId, kind: "fork", mode: "build" } as const;
    // Started, and never reports: it holds the one behind it.
    records.createThread({
      ...child,
      id: "blocker",
      title: "Blocker",
      lifecycle: "active",
      brief: "Hold.",
    });
    records.createThread({
      ...child,
      id: "later",
      title: "Later",
      lifecycle: "draft",
      brief: "Do it later.",
      dependsOn: ["blocker"],
    });
    records.createThread({ ...child, id: "mine", title: "Mine", lifecycle: "draft" });
    const later = await canopy("wait", "later", "--timeout", "1");
    expect(later.code).toBe(1);
    expect(later.stderr).toBe("canopy: timed out after 1s; still waiting_on_sibling\n");
    const mine = await canopy("wait", "mine", "--timeout", "20");
    expect(mine.code).toBe(0);
    expect(mine.stdout).toContain("status: idle");
  }, 40_000);

  it("takes a node by its ID or number once the tree is named", async () => {
    const node = records.getThread("later");
    if (node === undefined) throw new Error("no node");
    const byId = await canopy("--json", "read", node.id);
    const refs = [node.label, node.label.toLowerCase(), `#${node.number}`];
    const read = await Promise.all(
      refs.map((ref) => canopy("--json", "--tree", headId, "read", ref)),
    );
    expect(read.map(({ stdout }) => stdout)).toEqual(refs.map(() => byId.stdout));
    expect(JSON.parse(byId.stdout).thread.id).toBe(node.id);
    const [noTree, unknown] = await Promise.all([
      canopy("read", node.label),
      canopy("--tree", headId, "read", "9Z"),
    ]);
    expect(noTree.stderr).toContain("name the tree: --tree <tree>");
    expect(unknown).toEqual({
      code: 1,
      stdout: "",
      stderr: `canopy: no node '9Z' in tree '${headId}'\n`,
    });
  }, 40_000);

  it("wait: a node with a run in progress is busy until the timeout", async () => {
    const sent = await canopy("send", headId, "Hold on");
    expect(sent.stdout).toBe(`sent to ${headId}\n`);
    const { code, stderr } = await canopy("wait", headId, "--timeout", "1");
    expect(code).toBe(1);
    expect(stderr).toMatch(/^canopy: timed out after 1s; still (building|discussing)\n$/);
  }, 40_000);
});
