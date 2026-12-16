import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodePolicy, type SessionEvent } from "@pi-canopy/host/protocol/messages";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HostManager } from "@/features/engine/hosts/host-manager";
import { SessionRouter } from "@/features/engine/hosts/session-router";
import { createPiNodeEngine } from "@/features/engine/ports/node-engine-pi";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { NodeRuntime, type NodeRuntimeOptions } from "./node-runtime";

const SCRIPTED_EXTENSION = fileURLToPath(
  new URL(
    "../testing/scripted-extension.ts",
    import.meta.resolve("@pi-canopy/host/protocol/host-launch"),
  ),
);
const AssistantEnd = z.object({
  message: z.object({
    role: z.literal("assistant"),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  }),
});
const silent = { info: () => {}, warn: () => {}, error: () => {} };

let root: string;
let cwd: string;
let store: Store;
let rows: TreeRows;
let router: SessionRouter;
let manager: HostManager;
const runtimes: NodeRuntime[] = [];

beforeAll(async () => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "nr-"));
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "s1" }),
  );
  cwd = join(root, "repo");
  mkdirSync(cwd);
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  router = new SessionRouter({ log: silent });
  manager = new HostManager({
    dataDir: join(root, "data"),
    logsDir: join(root, "logs"),
    log: silent,
    agentDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
    },
    resolveRelease: () => ({
      source: "bundled",
      version: "1.10.0",
      reason: "no-install",
      note: "",
    }),
    bind: router.bind,
    onHostLost: (_record, reason, keys) => router.hostLost(keys, reason),
  });
});

afterAll(async () => {
  for (const runtime of runtimes) runtime.dispose();
  await manager.shutdownAll({ graceful: false });
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function runtime(options: Partial<NodeRuntimeOptions> = {}): NodeRuntime {
  const made = new NodeRuntime({
    rows,
    hosts: async () => manager,
    router,
    sessionDir: join(root, "sessions"),
    log: silent,
    ...options,
  });
  runtimes.push(made);
  return made;
}

function newNode(): string {
  return rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "t",
    root: { role: "plain_build", title: "root", cwd },
  }).root.id;
}

function prompt(text: string) {
  return { requestId: randomUUID(), kind: "prompt" as const, text };
}

function assistantTexts(events: readonly SessionEvent[]): string[] {
  return events.flatMap(({ event }) => {
    if (event.type !== "message_end") return [];
    const parsed = AssistantEnd.safeParse(event);
    return parsed.success ? parsed.data.message.content.flatMap((part) => part.text ?? []) : [];
  });
}

describe("NodeRuntime", () => {
  it("opens a closed node on delivery, records its session and tracks its status", async () => {
    const events: SessionEvent[] = [];
    const nodes = runtime({ onEvent: (_id, event) => events.push(event) });
    const engine = createPiNodeEngine(nodes);
    const id = newNode();
    expect(await nodes.state(id)).toBe("closed");
    expect(await nodes.state("pn_missing")).toBeUndefined();

    await engine.deliver({ nodeId: id, ...prompt("say hello") });

    const row = rows.node(id);
    expect(row?.sessionFile).toMatch(/\.jsonl$/);
    expect(row?.hostId).toBe(manager.hostFor(id)?.hostId);
    await vi.waitFor(() => expect(assistantTexts(events)).toContain("Hello from the script."), {
      timeout: 15_000,
    });
    await vi.waitFor(() => expect(rows.node(id)?.status).toBe("idle"));
    expect(await nodes.state(id)).toBe("idle");
  });

  it("gives a node with no folder one from prepare before it opens", async () => {
    const prepared: string[] = [];
    const nodes = runtime({
      prepare: async (row) => {
        prepared.push(row.id);
        rows.setCwd(row.id, cwd);
        return cwd;
      },
    });
    const created = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "t",
      root: { role: "plain_root", title: "root", cwd },
    });
    const [child] = rows.addNodes(created.tree.id, [
      { parentId: created.root.id, role: "plain_build", title: "child" },
    ]);
    if (child === undefined) throw new Error("child not added");

    await createPiNodeEngine(nodes).deliver({ nodeId: child.id, ...prompt("say hello") });

    expect(prepared).toEqual([child.id]);
    await vi.waitFor(() => expect(rows.node(child.id)?.status).toBe("idle"), { timeout: 15_000 });
  });

  it("closes an idle node and resumes the same file on the next delivery", async () => {
    const events: SessionEvent[] = [];
    const nodes = runtime({ idleMs: 300, onEvent: (_id, event) => events.push(event) });
    const engine = createPiNodeEngine(nodes);
    const id = newNode();
    await engine.deliver({ nodeId: id, ...prompt("say hello") });
    const file = rows.node(id)?.sessionFile;
    expect(file).toBeDefined();
    await vi.waitFor(() => expect(rows.node(id)?.status).toBe("closed"), { timeout: 15_000 });
    expect(await nodes.state(id)).toBe("closed");
    expect(manager.hostFor(id)).toBeUndefined();

    await engine.deliver({ nodeId: id, ...prompt("echo once more") });
    expect(rows.node(id)?.sessionFile).toBe(file);
    await vi.waitFor(
      () => expect(assistantTexts(events)).toEqual(["Hello from the script.", "ok"]),
      {
        timeout: 15_000,
      },
    );
    expect(file !== undefined && existsSync(file)).toBe(true);
  });

  it("reports a node idle once its run ends, but not when it opens or waits on a card", async () => {
    const idle: string[] = [];
    let waits = false;
    const nodes = runtime({ onIdle: (nodeId) => idle.push(nodeId), waitsOnCard: () => waits });
    const engine = createPiNodeEngine(nodes);
    const id = newNode();
    await nodes.ensureOpen(id);
    expect(idle).toEqual([]);

    await engine.deliver({ nodeId: id, ...prompt("say hello") });
    await vi.waitFor(() => expect(idle).toEqual([id]), { timeout: 15_000 });

    waits = true;
    await engine.deliver({ nodeId: id, ...prompt("echo once more") });
    await vi.waitFor(() => expect(rows.node(id)?.status).toBe("waiting"), { timeout: 15_000 });
    const before = rows.node(id)?.sessionFile;
    await vi.waitFor(async () => expect(await nodes.state(id)).toBe("idle"), { timeout: 15_000 });
    expect(rows.node(id)?.sessionFile).toBe(before);
    expect(idle).toEqual([id]);
  });

  it("parks a node on a card: closes its session once idle and shows it waiting", async () => {
    let waits = false;
    const nodes = runtime({ waitsOnCard: () => waits });
    const engine = createPiNodeEngine(nodes);
    const id = newNode();
    await engine.deliver({ nodeId: id, ...prompt("say hello") });
    await vi.waitFor(() => expect(rows.node(id)?.status).toBe("idle"), { timeout: 15_000 });

    waits = true;
    nodes.park(id);
    await vi.waitFor(() => expect(manager.hostFor(id)).toBeUndefined());
    expect(rows.node(id)?.status).toBe("waiting");
    expect(await nodes.state(id)).toBe("closed");

    waits = false;
    nodes.refresh(id);
    expect(rows.node(id)?.status).toBe("closed");
  });

  it("queues a message to a running node behind its turn instead of refusing it", async () => {
    const events: SessionEvent[] = [];
    const nodes = runtime({ onEvent: (_id, event) => events.push(event) });
    const engine = createPiNodeEngine(nodes);
    const id = newNode();
    await engine.deliver({ nodeId: id, ...prompt("wait a moment") });
    await vi.waitFor(() => expect(rows.node(id)?.status).toBe("running"), { timeout: 15_000 });

    await engine.deliver({ nodeId: id, ...prompt("say hello"), whenBusy: "followUp" });

    await vi.waitFor(
      () => expect(assistantTexts(events)).toEqual(["Waited.", "Hello from the script."]),
      { timeout: 15_000 },
    );
  });

  it("opens a node once when deliveries race", async () => {
    const nodes = runtime();
    const id = newNode();
    const [a, b] = await Promise.all([nodes.ensureOpen(id), nodes.ensureOpen(id)]);
    expect(a.connection).toBe(b.connection);
    expect(manager.hostFor(id)?.hasSession(id)).toBe(true);
    await nodes.close(id);
    expect(rows.node(id)?.status).toBe("closed");
    expect(nodes.openNow(id)).toBeUndefined();
  });

  it("routes the node's canopy tool calls to its handler", async () => {
    const calls: unknown[] = [];
    const events: SessionEvent[] = [];
    const nodes = runtime({
      onEvent: (_id, event) => events.push(event),
      tools: () => [
        {
          name: "canopy_echo",
          label: "Echo",
          description: "Echo the text.",
          parameters: { type: "object", properties: { text: { type: "string" } } },
        },
      ],
      handler: () => ({
        tool: async (request) => {
          calls.push(request.args);
          return { content: [{ type: "text", text: "echo: hi" }], isError: false };
        },
      }),
    });
    const id = newNode();
    await createPiNodeEngine(nodes).deliver({ nodeId: id, ...prompt("echo through canopy") });
    await vi.waitFor(() => expect(assistantTexts(events)).toContain("Echoed."), {
      timeout: 15_000,
    });
    expect(calls).toEqual([{ text: "hi" }]);
  });

  it("pushes a node's changed policy to its open session, and skips a closed one", async () => {
    const policies: string[][] = [];
    let hidden = ["subagent"];
    const nodes = runtime({
      policy: () => {
        policies.push(hidden);
        return NodePolicy.parse({ root: cwd, writes: true, hiddenTools: hidden });
      },
    });
    const id = newNode();
    await nodes.pushPolicy(id);
    expect(policies).toEqual([]);

    await nodes.ensureOpen(id);
    hidden = [];
    await nodes.pushPolicy(id);
    expect(policies).toEqual([["subagent"], []]);
    await nodes.close(id);
  });

  it("marks a lost host's nodes interrupted and closed; only a mid-run one crashed", async () => {
    const crashed: string[] = [];
    const nodes = runtime({ onCrashed: (nodeId) => crashed.push(nodeId) });
    const engine = createPiNodeEngine(nodes);
    const quiet = newNode();
    const busy = newNode();
    await nodes.ensureOpen(quiet);
    await engine.deliver({ nodeId: busy, ...prompt("wait a minute") });
    await vi.waitFor(() => expect(rows.node(busy)?.status).toBe("running"), { timeout: 15_000 });
    const host = manager.hostFor(busy);
    expect(host).toBeDefined();
    expect(manager.hostFor(quiet)).toBe(host);
    if (host === undefined) return;
    process.kill(host.hello.pid, "SIGKILL");
    await vi.waitFor(() => expect(rows.node(busy)?.status).toBe("interrupted"), {
      timeout: 15_000,
    });
    expect(rows.node(quiet)?.status).toBe("interrupted");
    expect(await nodes.state(quiet)).toBe("closed");
    expect(crashed).toEqual([busy]);
    // Reopening waits for the dead host's file lock to go stale (10 s); the outbox retries until then.
  });

  it("opens a fork as a copy of its source under the source's pi session id", async () => {
    const first = runtime();
    const engine = createPiNodeEngine(first);
    const source = newNode();
    await engine.deliver({ nodeId: source, ...prompt("say hello") });
    await vi.waitFor(() => expect(rows.node(source)?.status).toBe("idle"), { timeout: 15_000 });
    const sourceRow = rows.node(source);
    if (sourceRow?.sessionFile === undefined) throw new Error("no source session");
    const from = sourceRow.sessionFile;
    const { header, entries } = await readSessionFile(from);
    const leaf = entries[0]?.entry.id ?? "";
    const [fork] = rows.addNodes(sourceRow.treeId, [
      { parentId: sourceRow.id, role: "plain_build", title: "fork", cwd, fork: { from, leaf } },
    ]);
    const id = fork?.id ?? "";

    await first.ensureOpen(id);

    const file = rows.node(id)?.sessionFile ?? "";
    expect(dirname(file)).toBe(join(root, "sessions", id));
    const copy = await readSessionFile(file);
    expect(copy.header?.id).toBe(header?.id);
    // The copy ends at `leaf`; opening it appends the session's own setup entries after that.
    const ids = copy.entries.map(({ entry }) => entry.id);
    expect(ids[0]).toBe(leaf);
    expect(entries.slice(1).filter(({ entry }) => ids.includes(entry.id))).toEqual([]);

    // The server dies after the host wrote the fork and before the row recorded it.
    await first.close(id);
    store.db.prepare("UPDATE nodes SET session_file = NULL, host_id = NULL WHERE id = ?").run(id);
    const second = runtime();
    await second.reattach();
    await vi.waitFor(() => expect(rows.node(id)?.sessionFile).toBe(file));
    const sessions = readdirSync(dirname(file)).filter((name) => name.endsWith(".jsonl"));
    expect(sessions).toEqual([basename(file)]);
    await second.close(id);
  });

  it("reattaches after a server restart: a run that ended meanwhile reports idle", async () => {
    const first = runtime();
    const engine = createPiNodeEngine(first);
    const ended = newNode();
    const going = newNode();
    const idleNode = newNode();
    await first.ensureOpen(idleNode);
    await engine.deliver({ nodeId: ended, ...prompt("wait a moment") });
    await engine.deliver({ nodeId: going, ...prompt("wait a minute") });
    await vi.waitFor(() => expect(rows.node(going)?.status).toBe("running"), {
      timeout: 15_000,
    });
    // The server stops: the host keeps the sessions, nobody hears the first run end.
    first.dispose();
    await vi.waitFor(
      async () => {
        const replay = await manager
          .hostFor(ended)
          ?.connection.request("session.replay", { sessionKey: ended, sinceSeq: 1e15 });
        expect(replay?.status).toBe("idle");
      },
      { timeout: 15_000 },
    );
    expect(rows.node(ended)?.status).toBe("running");

    const idle: string[] = [];
    const second = runtime({ onIdle: (nodeId) => idle.push(nodeId) });
    await second.reattach();
    expect(idle).toEqual([ended]);
    expect(rows.node(ended)?.status).toBe("idle");
    expect(rows.node(going)?.status).toBe("running");
    expect(await second.state(going)).toBe("running");
    expect(await second.state(idleNode)).toBe("idle");
    await second.close(going);
  });
});
