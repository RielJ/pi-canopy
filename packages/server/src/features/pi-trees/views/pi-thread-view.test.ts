/**
 * The S28 golden check for pi nodes: a scripted run on a real host, streamed through the node
 * relay, folds into the view Pi Durable showed for the same scenario
 * (`engine/live/fixtures/durable-views.json`), both live and for a watcher that arrives later and
 * reads the session file.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Card } from "@pi-canopy/shared/engine/cards";
import { HostManager } from "@/features/engine/hosts/host-manager";
import { SessionRouter } from "@/features/engine/hosts/session-router";
import {
  type NormalView,
  normalizeView,
  type ViewLike,
} from "@/features/engine/live/fixtures/normalize-view";
import { createPiNodeEngine } from "@/features/engine/ports/node-engine-pi";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { NodeRuntime } from "../nodes/node-runtime";
import { TreeRows } from "../tree-rows";
import { openPiNodeRelay, PiNodeViews } from "./pi-thread-view";

const SCRIPTED_EXTENSION = fileURLToPath(
  new URL(
    "../testing/scripted-extension.ts",
    import.meta.resolve("@pi-canopy/host/protocol/host-launch"),
  ),
);
const GOLDEN: Record<string, NormalView> = JSON.parse(
  readFileSync(new URL("../../engine/live/fixtures/durable-views.json", import.meta.url), "utf8"),
);
const silent = { info: () => {}, warn: () => {}, error: () => {} };

let root: string;
let store: Store;
let manager: HostManager;

beforeAll(async () => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "tv-"));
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
  const router = new SessionRouter({ log: silent });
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
  routerRef = router;
});

let routerRef: SessionRouter;

afterAll(async () => {
  await manager.shutdownAll({ graceful: false });
  store.close();
  rmSync(root, { recursive: true, force: true });
});

/** A client's copy of the relayed view: the first value, advanced by each batch of ops. */
function mirror() {
  let value: JsonValue | undefined;
  return {
    sink: {
      value: (first: JsonValue) => {
        value = first;
      },
      ops: (ops: readonly Op[]) => {
        if (value === undefined) throw new Error("ops before the first value");
        value = applyImmutable(value, ops);
      },
    },
    normal(): NormalView {
      if (value === undefined) throw new Error("no value yet");
      // The relayed value is the JSON of a `PiThreadView`, which `normalizeView` reads.
      const view: ViewLike = JSON.parse(JSON.stringify(value));
      return normalizeView(view);
    },
  };
}

describe("pi node thread view", () => {
  it("streams a node's run as the golden view, live and to a later watcher", async () => {
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
    let views: PiNodeViews | undefined;
    const nodes = new NodeRuntime({
      rows,
      hosts: async () => manager,
      router: routerRef,
      sessionDir: join(root, "sessions"),
      log: silent,
      onEvent: (id, event) => views?.onEvent(id, event),
      onOpen: (id) => views?.onOpen(id),
    });
    views = new PiNodeViews({ rows, nodes });
    const cwd = join(root, "repo");
    mkdirSync(cwd);
    const { root: head } = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "t",
      root: { role: "feature_head", title: "t", cwd },
    });

    try {
      // Watching before the session opens: the view starts empty and fills in live.
      const live = mirror();
      const relay = await openPiNodeRelay({ views, nodeId: head.id, sink: live.sink });
      expect(relay).toBeDefined();
      expect(live.normal()).toEqual({ entries: [], busy: false });

      await createPiNodeEngine(nodes).deliver({
        nodeId: head.id,
        requestId: randomUUID(),
        kind: "prompt",
        text: "say hello",
      });
      await vi.waitFor(() => expect(live.normal()).toEqual(GOLDEN.text), { timeout: 15_000 });

      // A watcher that arrives after the run reads the file and the open session's replay.
      const later = mirror();
      const second = await openPiNodeRelay({ views, nodeId: head.id, sink: later.sink });
      expect(later.normal()).toEqual(GOLDEN.text);
      second?.stop();
      relay?.stop();

      // With no watcher left the view is dropped; a closed node is read from its file alone.
      await nodes.close(head.id);
      expect(views.view(head.id)).toBeUndefined();
      const cold = mirror();
      const third = await openPiNodeRelay({ views, nodeId: head.id, sink: cold.sink });
      expect(cold.normal()).toEqual(GOLDEN.text);
      third?.stop();
    } finally {
      nodes.dispose();
    }
  }, 30_000);

  it("carries the node's open dialog cards, not its approvals, and sends them as ops", async () => {
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
    const { root } = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "t",
      root: { role: "feature_head", title: "Head", cwd: "/repo" },
    });
    const owner = { type: "node" as const, treeId: root.id, nodeId: root.id };
    const base = { owner, createdAt: 1, status: { state: "open" as const } };
    const confirm: Card = {
      ...base,
      id: 1,
      source: "extension",
      prompt: { kind: "confirm", title: "Go?", message: "" },
    };
    const approval: Card = {
      ...base,
      id: 2,
      source: "canopy",
      prompt: {
        kind: "approval",
        request: { callId: "c1", tool: "write", reason: "r", detail: "/x" },
      },
    };
    let open: Card[] = [];
    const views = new PiNodeViews({
      rows,
      nodes: { openNow: () => undefined },
      cards: () => open,
    });
    const sink = {
      value: vi.fn<(value: JsonValue) => void>(),
      ops: vi.fn<(ops: readonly Op[]) => void>(),
    };
    const relay = await openPiNodeRelay({ views, nodeId: root.id, sink });
    expect(sink.value.mock.calls[0]?.[0]).not.toHaveProperty(["docs", "canopy.cards"]);

    open = [confirm, approval];
    views.cardsChanged(root.id);
    await vi.waitFor(() => expect(sink.ops).toHaveBeenCalled());
    expect(views.view(root.id)?.docs["canopy.cards"]).toEqual({ cards: [confirm] });
    relay?.stop();
  });

  it("relays nothing for an unknown node", async () => {
    const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
    const views = new PiNodeViews({ rows, nodes: { openNow: () => undefined } });
    const sink = {
      value: vi.fn<(value: JsonValue) => void>(),
      ops: vi.fn<(ops: readonly Op[]) => void>(),
    };
    await expect(
      openPiNodeRelay({ views, nodeId: "pt_00000000-0000-0000-0000-000000000000", sink }),
    ).resolves.toBeUndefined();
    expect(sink.value).not.toHaveBeenCalled();
  });
});
