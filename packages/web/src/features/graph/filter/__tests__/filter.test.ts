import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/threads/thread-status";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import {
  activeFilterCount,
  tagOptions,
  edgeMatchesFilter,
  keptKey,
  keptThreadIds,
  matchesFilter,
  STATUS_GROUPS,
  statusGroup,
  type ThreadFilter,
} from "../filter";

const STATUS_EXAMPLES: Record<ThreadStatus["kind"], ThreadStatus> = {
  archived: { kind: "archived" },
  dropped: { kind: "dropped" },
  done: { kind: "done" },
  completing: { kind: "completing" },
  checking: { kind: "checking" },
  checks_queued: { kind: "checks_queued", since: 0 },
  waiting_on_node: { kind: "waiting_on_node", nodeId: "n2", title: "API" },
  waiting_on_parent: { kind: "waiting_on_parent" },
  building: { kind: "building" },
  discussing: { kind: "discussing" },
  splitting: { kind: "splitting" },
  queued: { kind: "queued", position: 1 },
  merged: { kind: "merged" },
  failed: { kind: "failed", reason: "boom" },
  blocked: { kind: "blocked" },
  waiting: { kind: "waiting", settled: 0, total: 2 },
  waiting_on_command: { kind: "waiting_on_command" },
  waiting_on_sibling: { kind: "waiting_on_sibling" },
  behind_dep: { kind: "behind_dep" },
  ready: { kind: "ready" },
  needs_you: { kind: "needs_you", cause: "ask_user" },
  idle: { kind: "idle" },
};

function node(id: string, overrides: Partial<TreeNode> = {}): TreeNode {
  return graphNode(id, overrides);
}

describe("matchesFilter: a node's ID", () => {
  it.each(["3a.4a", "#14", "14", "palette", "3A.4A palette"])("finds it by %s", (q) => {
    const colours = node("n", { nodeLabel: "3A.4A", number: 14, title: "Palette" });
    const other = node("o", { nodeLabel: "3A", number: 1, title: "Lexer" });
    expect(matchesFilter(colours, { q })).toBe(true);
    expect(matchesFilter(other, { q })).toBe(false);
  });
});

describe("statusGroup", () => {
  it("puts every status kind in the W8 group the task names", () => {
    const groups = Object.fromEntries(
      THREAD_STATUS_PRECEDENCE.map((kind) => [kind, statusGroup(STATUS_EXAMPLES[kind])]),
    );
    expect(groups).toEqual({
      archived: "archived",
      dropped: "dropped",
      done: "done",
      completing: "running",
      checking: "running",
      checks_queued: "queued",
      waiting_on_node: "waiting",
      waiting_on_parent: "waiting",
      building: "running",
      discussing: "running",
      splitting: "running",
      queued: "queued",
      merged: "done",
      failed: "failed",
      blocked: "waiting",
      waiting: "waiting",
      waiting_on_command: "waiting",
      waiting_on_sibling: "waiting",
      behind_dep: "waiting",
      ready: "ready",
      needs_you: "needs_you",
      idle: "idle",
    });
    // Every group is reachable from some status.
    expect(new Set(Object.values(groups))).toEqual(new Set(STATUS_GROUPS));
  });
});

describe("matchesFilter", () => {
  const thread = node("a", {
    title: "Split the Sync client",
    mode: "build",
    status: { kind: "building" },
  });

  it("matches everything with an empty filter", () => {
    for (const status of Object.values(STATUS_EXAMPLES)) {
      expect(matchesFilter(node("x", { status }), {})).toBe(true);
    }
    expect(matchesFilter(thread, { q: "  ", status: [], mode: [] })).toBe(true);
    expect(activeFilterCount({ q: "  ", status: [], mode: [], hideSettled: false })).toBe(0);
  });

  it("searches titles by every word, in any case", () => {
    expect(matchesFilter(thread, { q: "sync" })).toBe(true);
    expect(matchesFilter(thread, { q: "CLIENT split" })).toBe(true);
    expect(matchesFilter(thread, { q: "sync server" })).toBe(false);
  });

  it("matches a status group by any of its kinds", () => {
    const running: ThreadFilter = { status: ["running"] };
    expect(matchesFilter(node("b", { status: { kind: "completing" } }), running)).toBe(true);
    expect(matchesFilter(node("c", { status: { kind: "queued", position: 2 } }), running)).toBe(
      false,
    );
    const waiting: ThreadFilter = { status: ["waiting", "needs_you"] };
    expect(matchesFilter(node("d", { status: { kind: "behind_dep" } }), waiting)).toBe(true);
    expect(
      matchesFilter(node("e", { status: { kind: "needs_you", cause: "merge_conflict" } }), waiting),
    ).toBe(true);
    expect(matchesFilter(node("f", { status: { kind: "ready" } }), waiting)).toBe(false);
  });

  it("matches the mode, and needs every set control to match", () => {
    expect(matchesFilter(thread, { mode: ["build"] })).toBe(true);
    expect(matchesFilter(thread, { mode: ["discuss"] })).toBe(false);
    expect(matchesFilter(thread, { q: "sync", status: ["done"] })).toBe(false);
  });

  it("never matches a settled thread under Hide settled", () => {
    expect(matchesFilter(node("g", { status: { kind: "done" } }), { hideSettled: true })).toBe(
      false,
    );
    expect(matchesFilter(thread, { hideSettled: true })).toBe(true);
  });

  it("counts one per search, status group, mode and Hide settled", () => {
    expect(
      activeFilterCount({ q: "x", status: ["done", "ready"], mode: ["build"], hideSettled: true }),
    ).toBe(5);
  });
});

describe("edgeMatchesFilter", () => {
  const nodes = new Map([
    ["a", node("a", { title: "Alpha", status: { kind: "building" } })],
    ["b", node("b", { title: "Beta", status: { kind: "done" } })],
  ]);

  it("matches only when both ends match", () => {
    expect(edgeMatchesFilter(nodes, { source: "a", target: "b" }, {})).toBe(true);
    expect(edgeMatchesFilter(nodes, { source: "a", target: "b" }, { q: "alpha" })).toBe(false);
    const both: ThreadFilter = { status: ["running", "done"] };
    expect(edgeMatchesFilter(nodes, { source: "a", target: "b" }, both)).toBe(true);
  });

  it("counts an end that is not in the graph yet as matching", () => {
    expect(edgeMatchesFilter(nodes, { source: "a", target: "zz" }, { q: "alpha" })).toBe(true);
  });
});

describe("keptThreadIds", () => {
  // head (done) ─ a (dropped) ─ b (building)
  //            └ c (done) ─ d (archived)
  //            └ e (idle)
  const nodes = new Map(
    [
      node("head", { status: { kind: "done" } }),
      node("a", { parentId: "head", status: { kind: "dropped" } }),
      node("b", { parentId: "a", status: { kind: "building" } }),
      node("c", { parentId: "head", status: { kind: "done" } }),
      node("d", { parentId: "c", status: { kind: "archived" } }),
      node("e", { parentId: "head", status: { kind: "idle" } }),
    ].map((n) => [n.id, n]),
  );

  it("keeps everything when Hide settled is off", () => {
    expect(keptThreadIds(nodes, {})).toBeNull();
    expect(keptKey(null)).toBe("");
  });

  it("removes settled threads but keeps the settled ancestors a visible thread needs", () => {
    const kept = keptThreadIds(nodes, { hideSettled: true });
    expect([...(kept ?? [])].toSorted()).toEqual(["a", "b", "e", "head"]);
  });

  it("Hide settled removes a merged HEAD like a Done one", () => {
    const merged = new Map([["head", node("head", { status: { kind: "merged" } })]]);
    expect(keptThreadIds(merged, { hideSettled: true })?.size).toBe(0);
  });

  it("keeps nothing when every thread is settled", () => {
    const settled = new Map([...nodes].filter(([id]) => id === "head" || id === "c"));
    expect(keptThreadIds(settled, { hideSettled: true })?.size).toBe(0);
  });

  it("gives the same key for the same set in any order", () => {
    expect(keptKey(new Set(["b", "a"]))).toBe(keptKey(new Set(["a", "b"])));
  });
});

describe("tagOptions", () => {
  it("lists each tag once, sorted", () => {
    expect(tagOptions([{ tags: ["web", "auth"] }, { tags: ["web"] }, {}])).toEqual(["auth", "web"]);
  });
});
