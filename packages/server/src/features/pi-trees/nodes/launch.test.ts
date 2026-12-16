import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent } from "@pi-canopy/host/protocol/messages";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HostManager } from "@/features/engine/hosts/host-manager";
import { SessionRouter } from "@/features/engine/hosts/session-router";
import { startOutbox } from "@/features/engine/outbox/reconciler";
import { createPiNodeEngine } from "@/features/engine/ports/node-engine-pi";
import { createDocsRepo } from "@/features/store/docs-repo";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { driverKey, PiDriverDocs } from "../milestones/pi-milestones";
import { launchPiTree, launchRequestId } from "./launch";
import { NodeRuntime } from "./node-runtime";

const SCRIPTED_EXTENSION = fileURLToPath(
  new URL(
    "../testing/scripted-extension.ts",
    import.meta.resolve("@pi-canopy/host/protocol/host-launch"),
  ),
);
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const OutboxRow = z.object({ state: z.string(), node_id: z.string() });

let root: string;
let store: Store;
let manager: HostManager | undefined;

beforeAll(async () => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "lt-"));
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
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
});

afterAll(async () => {
  await manager?.shutdownAll({ graceful: false });
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("launchPiTree", () => {
  it("writes the tree and its brief in one commit; the outbox starts the HEAD, which goes idle", async () => {
    const cwd = join(root, "repo");
    mkdirSync(cwd);
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 41, now: () => 1 });
    const router = new SessionRouter({ log: silent });
    manager = new HostManager({
      dataDir: join(root, "data"),
      logsDir: join(root, "logs"),
      log: silent,
      agentDir: join(root, "agent"),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PI_CODING_AGENT_DIR: join(root, "agent"),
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
    const events: SessionEvent[] = [];
    const nodes = new NodeRuntime({
      rows,
      hosts: async () => {
        if (manager === undefined) throw new Error("no host manager");
        return manager;
      },
      router,
      sessionDir: join(root, "sessions"),
      log: silent,
      onEvent: (_id, event) => events.push(event),
    });

    const docs = createDocsRepo({ db: store.db, now: () => 1 });
    const { tree, head } = launchPiTree({
      rows,
      docs,
      launch: {
        projectId: "p1",
        title: "Faster search",
        brief: "say hello",
        cwd,
        role: "feature_head",
        git: {
          repoPath: cwd,
          branch: "canopy/feat-faster-search",
          mergeInto: "main",
          baseSha: "abc1234",
        },
        featureOf: "driver-1",
      },
    });
    expect(docs.read(PiGitDocs, gitKey(head.id, head.id))?.value).toEqual({
      repoPath: cwd,
      branch: "canopy/feat-faster-search",
      mergeInto: "main",
      baseSha: "abc1234",
    });
    expect(docs.read(PiDriverDocs, driverKey(head.id))?.value).toEqual({ driverId: "driver-1" });
    expect(tree).toMatchObject({ id: 42, engine: "pi", title: "Faster search" });
    expect(head).toMatchObject({ nodeNo: 1, role: "feature_head", cwd, status: "idle" });
    const queued = OutboxRow.parse(
      store.db.prepare("SELECT * FROM outbox WHERE request_id = ?").get(launchRequestId(tree.id)),
    );
    expect(queued).toEqual({ state: "pending", node_id: head.id });

    // A second server would find the pending row on start; this one sends it now.
    const outbox = startOutbox({
      store,
      engine: createPiNodeEngine(nodes),
      onError: (error) => {
        throw error;
      },
    });
    try {
      await vi.waitFor(
        () => expect(events.some(({ event }) => event.type === "agent_end")).toBe(true),
        { timeout: 15_000 },
      );
      await vi.waitFor(() => expect(rows.node(head.id)?.status).toBe("idle"));
      expect(rows.node(head.id)?.sessionFile).toMatch(/\.jsonl$/);
      const sent = OutboxRow.parse(
        store.db.prepare("SELECT * FROM outbox WHERE request_id = ?").get(launchRequestId(tree.id)),
      );
      expect(sent.state).toBe("sent");
    } finally {
      outbox.stop();
      nodes.dispose();
    }
  }, 30_000);

  it("queues nothing for a HEAD launched without a brief", () => {
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
    const docs = createDocsRepo({ db: store.db, now: () => 1 });
    const { tree, head } = launchPiTree({
      rows,
      docs,
      launch: { projectId: "p1", title: "Chat", cwd: root, role: "plain_root" },
    });
    expect(head.role).toBe("plain_root");
    expect(
      store.db.prepare("SELECT * FROM outbox WHERE request_id = ?").get(launchRequestId(tree.id)),
    ).toBeUndefined();
  });

  it("rolls the brief back with the tree", () => {
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
    const count = () =>
      store.db
        .prepare("SELECT (SELECT COUNT(*) FROM outbox) AS o, (SELECT COUNT(*) FROM trees) AS t")
        .get();
    const before = count();
    expect(() =>
      rows.createTree(
        { projectId: "p1", engine: "pi", title: "t", root: { role: "feature_head", title: "t" } },
        () => {
          throw new Error("boom");
        },
      ),
    ).toThrow("boom");
    expect(count()).toEqual(before);
  });
});
