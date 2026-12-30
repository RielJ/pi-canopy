/**
 * Random adds, inserts, moves, changed waits, drops and reopened nodes: every tree still finishes
 * once its leads dealt with the paused nodes, and no drop lets a node start before its time.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@pi-canopy/shared/json";
import { AfterDropSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openStore, type Store } from "@/features/store/store";
import {
  createThreadRecords,
  type ThreadRecord,
  type ThreadRecords,
} from "../../records/thread-records";
import { addChildren } from "../add-children";
import { ProposeChildrenArgsSchema } from "../child-args";
import { linkChildren } from "../child-links";
import { isOpen } from "../child-state";
import { createEditTools } from "../edit-tools";
import { markDropped } from "../mark-dropped";
import { byThreadId, pausedBy } from "../paused";
import type { ChildScheduler } from "../scheduler";
import { readSubtree } from "../subtree";

const SEEDS = 60;
const TURNS = 30;

let dir: string;
let store: Store;
let records: ThreadRecords;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-edits-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  records = createThreadRecords({ store });
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

/** Nothing starts by itself: the test runs the nodes. */
const scheduler: ChildScheduler = {
  startReady: () => [],
  kick: () => {},
  kickAll: () => {},
  alone: (_id, work) => work(),
  wentQuiet: () => {},
  start: () => {},
  stop: async () => {},
};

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

type State = Pick<ThreadRecord, "id" | "parentId" | "dependsOn" | "lifecycle">;

/**
 * What the node can do now: start once its lead runs and its waits are over, then finish last. A
 * wait on a dropped node is over: its lead takes it out.
 */
function nextOf(
  node: State,
  nodes: ReadonlyMap<string, State>,
): "active" | "completed" | undefined {
  const isDone = (id: string) => {
    const lifecycle = nodes.get(id)?.lifecycle;
    return lifecycle === "completed" || lifecycle === "dropped";
  };
  if (node.lifecycle === "draft") {
    const lead = nodes.get(node.parentId ?? "");
    return lead?.lifecycle !== "draft" && node.dependsOn.every(isDone) ? "active" : undefined;
  }
  const inside = [...nodes.values()].filter((other) => other.parentId === node.id);
  return node.lifecycle === "active" && inside.every(({ id }) => isDone(id))
    ? "completed"
    : undefined;
}

/** The nodes that never finish when everything that can run does. */
function stuckIn(tree: readonly State[]): string[] {
  const nodes = new Map(tree.map((node) => [node.id, node]));
  for (let moved = true; moved;) {
    moved = false;
    for (const node of nodes.values()) {
      const lifecycle = nextOf(node, nodes);
      if (lifecycle === undefined) continue;
      nodes.set(node.id, { ...node, lifecycle });
      moved = true;
    }
  }
  return [...nodes.values()].filter(isOpen).map(({ id }) => id);
}

/** The open nodes, outside `gone`, that must be done before this one can start. */
function workBefore(
  id: string,
  nodes: ReadonlyMap<string, ThreadRecord>,
  gone: ReadonlySet<string>,
): Set<string> {
  const found = new Set<string>();
  const seen = new Set<string>();
  const stack = [id];
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    if (seen.has(at)) continue;
    seen.add(at);
    const node = nodes.get(at);
    if (node === undefined || !isOpen(node)) continue;
    if (at !== id && !gone.has(at)) found.add(at);
    // What a started node waited for is over.
    if (node.lifecycle === "draft") stack.push(...node.dependsOn);
  }
  return found;
}

it("accepts no edit that leaves nodes stuck, and changes a place only when asked", () => {
  const tools = createEditTools({
    records,
    scheduler,
    outbox: { post: () => {} },
    notes: { clear: () => {} },
  });
  const wrong: string[] = [];
  const count = { add: 0, insert: 0, move: 0, wait: 0, refused: 0, forEver: 0 };
  const dropped = { stay: 0, up: 0, drop: 0, paused: 0, reopened: 0 };

  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const random = randomFrom(seed);
    const pick = <T>(items: readonly T[]): T | undefined => items[random(items.length)];
    const head = `head-${seed}`;
    records.createTree({
      tree: {
        harness: "pi",
        projectId: null,
        repo: { path: "/repo", baseBranch: "main", baseSha: "abc1234def" },
        title: "Root",
      },
      head: { id: head, title: "Root", mode: "discuss" },
    });
    const members = () => records.listThreads({ treeId: head, archived: true });
    let titles = 0;

    const add = (tree: readonly ThreadRecord[], editor: ThreadRecord, before?: ThreadRecord) => {
      const mine = tree.filter((node) => node.parentId === editor.id);
      const made: string[] = [];
      const children: JsonObject[] = Array.from({ length: before ? 1 : 1 + random(3) }, () => {
        const title = `n${(titles += 1)}`;
        const wait = random(2) === 0 ? pick(tree) : undefined;
        const after = random(3) === 0 ? undefined : pick([...made, ...mine.map((n) => n.label)]);
        made.push(title);
        return {
          title,
          brief: "Do it.",
          mode: "discuss",
          ...(before !== undefined
            ? { before: before.label }
            : after === undefined
              ? { independent: true }
              : { after }),
          ...(wait === undefined ? {} : { waitsFor: [{ node: wait.label, need: "its part" }] }),
        };
      });
      const args = ProposeChildrenArgsSchema.parse({ children });
      const subtree = readSubtree({ records, editorId: editor.id });
      if (!subtree.ok) throw new Error(subtree.error);
      const linked = linkChildren(subtree.value, args.children);
      if (!linked.ok) return linked.error;
      const added = addChildren({
        records,
        scheduler,
        tasks: { take: () => undefined },
        editorId: editor.id,
        children: linked.value,
        runSettings: [],
      });
      return added.ok ? undefined : added.error;
    };

    const use = (name: "move_node" | "update_node", input: JsonObject) => {
      const call = tools[name].prepare(input, head);
      if (call instanceof Promise || call.kind !== "ready") throw new Error(`${name}: bad input`);
      const { result } = call.run({ threadId: head, key: "k" });
      return result.kind === "error" ? result.text : undefined;
    };

    for (let turn = 0; turn < TURNS; turn += 1) {
      const tree = members();
      const where = `seed ${seed}, turn ${turn}`;
      const nodes = new Map(tree.map((node) => [node.id, node]));
      const kind = random(8);
      if (kind < 2) {
        // The tree runs while it is edited.
        const node = pick(tree.filter((each) => each.parentId !== null));
        const lifecycle = node === undefined ? undefined : nextOf(node, nodes);
        if (node !== undefined && lifecycle !== undefined) {
          records.updateThread({ id: node.id, patch: { lifecycle } });
        }
        continue;
      }
      if (random(8) === 0) {
        const node = pick(tree.filter((each) => each.lifecycle === "completed"));
        if (node === undefined) continue;
        // The done nodes above it are active again too, as in `reactivate.ts`.
        for (let at: ThreadRecord | undefined = node; at !== undefined;) {
          if (at.lifecycle === "completed") {
            records.updateThread({ id: at.id, patch: { lifecycle: "active" } });
          }
          at = nodes.get(at.parentId ?? "");
        }
        dropped.reopened += 1;
        const stuck = stuckIn(members());
        if (stuck.length > 0)
          wrong.push(`${where}: a reopened node left ${stuck.join(", ")} stuck`);
        continue;
      }
      if (random(6) === 0) {
        const node = pick(tree.filter((each) => each.parentId !== null && isOpen(each)));
        const after = pick(AfterDropSchema.options);
        if (node === undefined || after === undefined) continue;
        const subtree = readSubtree({ records, editorId: head });
        if (!subtree.ok) throw new Error(subtree.error);
        const within = tree.filter(
          (each) => isOpen(each) && subtree.value.isWithin(each.id, node.id),
        );
        const result = markDropped(records, { target: node, within, after });
        dropped[after] += 1;
        dropped.paused += result.paused.length;
        const now = byThreadId(members());
        const gone = new Set(result.nodes.map(({ id }) => id));
        const inside = new Set(within.map(({ id }) => id));
        if (result.nodes.some((each) => !inside.has(each.id) && each.lifecycle === "active")) {
          wrong.push(`${where}: ${after} dropped a node that runs`);
        }
        for (const each of now.values()) {
          if (each.lifecycle !== "draft" || pausedBy(each, now).length > 0) continue;
          const later = workBefore(each.id, now, new Set());
          for (const id of workBefore(each.id, nodes, gone)) {
            // It also counts when a paused node stands in between.
            const isHeld = [...later].some((dep) => {
              const held = now.get(dep);
              return held !== undefined && pausedBy(held, now).length > 0;
            });
            if (!later.has(id) && !isHeld) {
              wrong.push(
                `${where}: ${after} lets ${each.label} start before ${now.get(id)?.label}`,
              );
            }
          }
        }
        const stuck = stuckIn([...now.values()]);
        if (stuck.length > 0) wrong.push(`${where}: ${after} left ${stuck.join(", ")} stuck`);
        continue;
      }
      const drafts = tree.filter((node) => node.lifecycle === "draft");
      const target = pick(drafts);
      const editor = pick(tree.filter((node) => isOpen(node) && node.lifecycle !== "draft"));
      if (editor === undefined) throw new Error("the head is gone");

      const edit = ((): { name: keyof typeof count; run: () => string | undefined } => {
        if (target === undefined || kind < 4) return { name: "add", run: () => add(tree, editor) };
        const lead = nodes.get(target.parentId ?? "") ?? editor;
        if (kind === 4) return { name: "insert", run: () => add(tree, lead, target) };
        if (kind === 5) {
          const wait = pick(tree);
          const waitsFor =
            wait === undefined || wait.id === target.id ? [] : [{ node: wait.label, need: "it" }];
          const input: JsonObject =
            random(3) === 0 && target.afterId !== null ? { startEarly: true } : { waitsFor };
          return {
            name: "wait",
            run: () => use("update_node", { threadId: target.label, ...input }),
          };
        }
        const beside = pick(tree.filter((node) => node.parentId === target.parentId));
        const place: JsonObject =
          beside === undefined || random(6) === 0
            ? { independent: true }
            : { [random(2) === 0 ? "after" : "before"]: beside.label };
        const only = random(2) === 0;
        return {
          name: "move",
          run: () => use("move_node", { threadId: target.label, ...place, only }),
        };
      })();

      const refused = records.batch(edit.run);
      const next = members();
      if (refused !== undefined) {
        if (JSON.stringify(next) !== JSON.stringify(tree))
          wrong.push(`${where}: refused, but wrote`);
        count.refused += 1;
        if (refused.includes("for ever")) count.forEver += 1;
        continue;
      }
      count[edit.name] += 1;
      const stuck = stuckIn(next);
      if (stuck.length > 0) wrong.push(`${where}: ${edit.name} left ${stuck.join(", ")} stuck`);
      for (const node of next) {
        const before = nodes.get(node.id);
        if (before === undefined) continue;
        const isMoved = node.afterId !== before.afterId;
        if (
          node.label !== before.label ||
          node.parentId !== before.parentId ||
          (isMoved && (edit.name === "wait" || edit.name === "add"))
        ) {
          wrong.push(`${where}: ${edit.name} changed the ID, lead or place of ${before.label}`);
        }
      }
    }
  }

  expect(wrong).toEqual([]);
  // Each outcome is common enough to mean something.
  const { add: adds, insert, move, wait, forEver } = count;
  expect(Math.min(adds, insert, move, wait)).toBeGreaterThan(50);
  expect(forEver).toBeGreaterThan(30);
  expect(Math.min(...Object.values(dropped))).toBeGreaterThan(10);
}, 20_000);
