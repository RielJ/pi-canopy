import { describe, expect, it } from "vitest";
import { validateDependsOn } from "../../plans/dependencies";
import { rowsOf } from "../rows";
import { type CheckedNode, findStuck, type Wait } from "../stuck-check";

const node = (
  id: string,
  parentId: string | null,
  rest: Partial<CheckedNode> = {},
): CheckedNode => ({
  id,
  parentId,
  afterId: null,
  startedEarly: false,
  progress: "waiting",
  waits: [],
  needs: [],
  ...rest,
});
const all = (id: string): Wait => ({ kind: "all", id });
const one = (id: string): Wait => ({ kind: "one", id, isHandedOver: false });

describe("findStuck", () => {
  const leads = (a1: Wait, b1: Wait) => [
    node("head", null, { progress: "started" }),
    node("a", "head", { progress: "started" }),
    node("b", "head", { progress: "started" }),
    node("a1", "a", { waits: [a1] }),
    node("b1", "b", { waits: [b1] }),
  ];

  it("refuses two nodes that each need all of the other's lead, and names both", () => {
    const error = findStuck(leads(all("b"), all("a")));
    expect(error?.kind).toBe("stuck");
    expect(error?.loop.toSorted()).toEqual(["a", "a1", "b", "b1"]);
  });

  it("accepts them when one only needs something the other lead hands over", () => {
    expect(findStuck(leads(all("b"), one("a")))).toBeNull();
  });

  it("refuses two running nodes that wait for each other's answer", () => {
    const asks = (id: string, other: string) =>
      node(id, "head", { progress: "started", needs: [other] });
    const nodes = [node("head", null, { progress: "started" }), asks("a", "b"), asks("b", "a")];
    expect(findStuck(nodes)).toEqual({ kind: "stuck", loop: ["a", "b"] });
  });

  // Nothing is stuck here, but `a` would be in a row below `b` and `b` in one below `a`.
  it.each(["waiting", "started", "done"] as const)(
    "keeps the place of a node that was started early, when it is %s",
    (progress) => {
      const nodes = [
        node("head", null, { progress: "started" }),
        node("a", "head", { waits: [all("b")] }),
        node("b", "head", { afterId: "a", startedEarly: true, progress }),
      ];
      expect(findStuck(nodes)).toEqual({ kind: "rows", loop: ["a", "b"] });
    },
  );
});

/** mulberry32: the same numbers on every run. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

/** Runs one step of one node, as canopy would. Undefined when the node cannot go on now. */
function step(tree: readonly CheckedNode[], id: string, handed: Set<string>) {
  const get = (other: string) => tree.find((candidate) => candidate.id === other);
  const isDone = (other: string) => get(other)?.progress === "done";
  const self = get(id);
  if (self === undefined || self.progress === "done") return undefined;
  const change = (patch: Partial<CheckedNode>) =>
    tree.map((other) => (other.id === id ? { ...other, ...patch } : other));

  if (self.progress === "waiting") {
    const leadRuns = self.parentId === null || get(self.parentId)?.progress !== "waiting";
    const placeFree = self.afterId === null || self.startedEarly || isDone(self.afterId);
    const waitsOver = self.waits.every(
      (wait) =>
        isDone(wait.id) || (wait.kind === "one" && (wait.isHandedOver || handed.has(wait.id))),
    );
    return leadRuns && placeFree && waitsOver ? change({ progress: "started" }) : undefined;
  }
  if (!self.needs.every((other) => isDone(other) || handed.has(other))) return undefined;
  if (!handed.has(id)) {
    handed.add(id);
    return change({ needs: [] });
  }
  const isInside = (other: CheckedNode): boolean =>
    other.parentId === id || tree.some((mid) => mid.id === other.parentId && isInside(mid));
  if (tree.some((other) => other.progress !== "done" && isInside(other))) return undefined;
  return change({ progress: "done" });
}

/** Runs the tree until nothing can go on. True when every node finished. */
function finishes(start: readonly CheckedNode[]): boolean {
  let tree = start;
  const handed = new Set<string>();
  for (let moved = true; moved;) {
    moved = false;
    for (const { id } of start) {
      const next = step(tree, id, handed);
      if (next === undefined) continue;
      tree = next;
      moved = true;
    }
  }
  return tree.every((node) => node.progress === "done");
}

/** Rows by pushing nodes down until they settle; undefined when they never do. */
function settledRows(tree: readonly CheckedNode[]): Map<string, number> | undefined {
  const rows = new Map(tree.map((node) => [node.id, 0]));
  for (let round = 0; round <= tree.length; round += 1) {
    let moved = false;
    for (const { id, parentId, afterId, waits } of tree) {
      for (const above of [parentId, afterId, ...waits.map((wait) => wait.id)]) {
        const least = above === null ? 0 : (rows.get(above) ?? 0) + 1;
        if (least <= (rows.get(id) ?? 0)) continue;
        rows.set(id, least);
        moved = true;
      }
    }
    if (!moved) return rows;
  }
  return undefined;
}

describe("findStuck on random trees", () => {
  it("refuses exactly the edits that leave nodes stuck or without a row", () => {
    const count = { accepted: 0, stuck: 0, rows: 0, missedByOldCheck: 0 };

    for (let seed = 1; seed <= 500; seed += 1) {
      const random = randomFrom(seed);
      const pick = <T>(items: readonly T[]): T | undefined => items[random(items.length)];
      let tree: readonly CheckedNode[] = [node("head", null, { progress: "started" })];

      const randomWait = (): Wait[] => {
        const target = pick(tree);
        if (target === undefined) return [];
        return [random(3) === 0 ? one(target.id) : all(target.id)];
      };
      const sibling = (parentId: string | null, not?: string): string | null =>
        pick(tree.filter((other) => other.parentId === parentId && other.id !== not))?.id ?? null;
      const change = (id: string, patch: Partial<CheckedNode>) =>
        tree.map((other) => (other.id === id ? { ...other, ...patch } : other));
      const waiting = () => pick(tree.filter((other) => other.progress === "waiting"));

      /** The tree after a random edit, and the node it changed. */
      const edit = (): { id: string; next: readonly CheckedNode[] } | undefined => {
        const kind = random(9);
        if (kind < 3) {
          const lead = pick(tree.filter((other) => other.progress !== "done"));
          if (lead === undefined) return undefined;
          const id = `n${tree.length}`;
          const afterId = random(2) === 0 ? sibling(lead.id) : null;
          const waits = random(2) === 0 ? randomWait() : [];
          return { id, next: [...tree, node(id, lead.id, { afterId, waits })] };
        }
        if (kind === 8) {
          const running = pick(
            tree.filter((other) => other.progress === "started" && other.parentId !== null),
          );
          const needed = pick(tree);
          if (running === undefined || needed === undefined) return undefined;
          const needs = [...running.needs, needed.id];
          return { id: running.id, next: change(running.id, { needs }) };
        }
        const target = waiting();
        if (target === undefined) return undefined;
        const { id } = target;
        if (kind < 6)
          return { id, next: change(id, { waits: [...target.waits, ...randomWait()] }) };
        if (kind === 6) return { id, next: change(id, { startedEarly: true }) };
        const afterId = sibling(target.parentId, id);
        return { id, next: change(id, { afterId, startedEarly: false }) };
      };

      for (let turn = 0; turn < 40; turn += 1) {
        if (random(3) === 0) {
          // The tree runs while it is edited. What was handed over by now is not asked for again.
          const runner = pick(tree.filter((other) => other.parentId !== null));
          if (runner !== undefined) tree = step(tree, runner.id, new Set()) ?? tree;
          continue;
        }
        const edited = edit();
        if (edited === undefined) continue;
        const { id, next } = edited;
        const error = findStuck(next);
        const settled = settledRows(next);
        const calculated = rowsOf(
          next.map((n) => ({ ...n, waitsFor: n.waits.map((wait) => wait.id) })),
        );

        const verdict = !finishes(next) ? "stuck" : settled === undefined ? "rows" : "accepted";
        expect(error?.kind ?? "accepted", `seed ${seed}, turn ${turn}`).toBe(verdict);
        expect(settled ?? calculated, `seed ${seed}, turn ${turn}`).toEqual(calculated);
        if (error === null) {
          count.accepted += 1;
          tree = next;
          continue;
        }
        count[error.kind] += 1;
        if (error.kind === "stuck") {
          const dependsOn = (n: CheckedNode) => [
            ...new Set([
              ...(n.afterId === null || n.startedEarly ? [] : [n.afterId]),
              ...n.waits.map((wait) => wait.id),
            ]),
          ];
          const threads = next.map((n) => ({ ...n, rootId: "head", dependsOn: dependsOn(n) }));
          const self = threads.find((thread) => thread.id === id);
          if (self === undefined) throw new Error(`${id} is not in the tree`);
          const old = validateDependsOn({ thread: self, dependsOn: self.dependsOn, threads });
          if (old.ok) count.missedByOldCheck += 1;
        }
      }
    }

    // Each outcome is common enough to mean something.
    expect(count.accepted).toBeGreaterThan(5_000);
    expect(count.stuck).toBeGreaterThan(500);
    expect(count.rows).toBeGreaterThan(20);
    expect(count.missedByOldCheck).toBeGreaterThan(100);
  });
});
