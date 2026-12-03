import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import {
  TREE_MILESTONE_ENTRY_KIND,
  TreeMilestoneEntryDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import {
  type MilestoneInput,
  type MilestoneProjection,
  milestoneDraft,
  milestoneText,
  newEvents,
  watchMilestones,
} from "./milestones";

function head(id: string, fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "head",
    title: `Tree ${id}`,
    rootId: id,
    parentId: null,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    lead: "head",
    featureBranch: `canopy/feat-${id}`,
    featureOf: "driver",
    ...fields,
  });
}

function world(initial: [string, ThreadDoc][]) {
  const docs = new Map(initial);
  const listeners = new Set<() => void>();
  const projection: MilestoneProjection = {
    ready: async () => {},
    thread: (id) => {
      const doc = docs.get(id);
      return doc === undefined ? undefined : { id, doc };
    },
    threads: () => [...docs].map(([id, doc]) => ({ id, doc })),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const put = (id: string, doc: ThreadDoc) => {
    docs.set(id, doc);
    for (const listener of listeners) listener();
  };
  const edit = (id: string, change: Partial<ThreadDoc>) => {
    const doc = docs.get(id);
    if (doc === undefined) throw new Error(`no ${id}`);
    put(id, { ...doc, ...change });
  };
  const written: MilestoneInput[] = [];
  const watcher = watchMilestones({
    projection,
    append: async (input) => {
      written.push(input);
    },
    log: pino({ level: "silent" }),
  });
  return { put, edit, written, watcher };
}

describe("newEvents", () => {
  it("reports a launch, or a waiting launch, once", () => {
    expect(newEvents(head("a", {}), new Set())).toEqual(["launched"]);
    expect(newEvents(head("b", { waitsOn: ["a"] }), new Set())).toEqual(["waiting"]);
    expect(newEvents(head("b", {}), new Set(["waiting"]))).toEqual([]);
  });

  it("reports each later field once", () => {
    const doc = head("a", {
      released: { at: 1 },
      featureDone: { summary: "s", at: 2 },
      mergeState: "merged",
    });
    expect(newEvents(doc, new Set(["launched"]))).toEqual(["released", "done", "merged"]);
    expect(newEvents(doc, new Set(["launched", "released", "done", "merged"]))).toEqual([]);
  });
});

describe("milestoneDraft", () => {
  it("is a write with model text, parseable data and a per-event request id (FR-M2)", () => {
    const draft = milestoneDraft(
      "Login",
      { rootId: "b", event: "waiting", blockers: [{ rootId: "a", title: "Schema" }] },
      7,
    );
    expect(draft.type).toBe("write");
    expect(draft.requestId).toBe("milestone:b:waiting");
    expect(draft.entry.kind).toBe(TREE_MILESTONE_ENTRY_KIND);
    expect(draft.entry.model).toEqual([
      {
        role: "user",
        content:
          '[Tree milestone] Tree "Login" launched. It waits for "Schema" to merge, then starts from the base branch.',
        timestamp: 7,
      },
    ]);
    expect(TreeMilestoneEntryDataSchema.parse(draft.entry.data)).toMatchObject({
      rootId: "b",
      event: "waiting",
      blockers: [{ rootId: "a", title: "Schema" }],
    });
  });

  it("names the reason a release failed", () => {
    expect(milestoneText("B", { rootId: "b", event: "release_failed", reason: "x" })).toBe(
      'Tree "B" did not start: x. The user must resolve it.',
    );
  });
});

describe("watchMilestones", () => {
  it("writes nothing for trees that existed at boot", async () => {
    const { written, watcher } = world([
      ["a", head("a", { featureDone: { summary: "s", at: 1 } })],
    ]);
    await watcher.settled();
    expect(written).toEqual([]);
    watcher.stop();
  });

  it("writes a new tree's launch, then each change once", async () => {
    const { put, edit, written, watcher } = world([["a", head("a", {})]]);
    await watcher.settled();
    put("b", head("b", { waitsOn: ["a"] }));
    await vi.waitFor(() =>
      expect(written).toEqual([
        { rootId: "b", event: "waiting", blockers: [{ rootId: "a", title: "Tree a" }] },
      ]),
    );
    edit("a", { mergeState: "merged" });
    edit("b", { waitsOn: undefined, released: { at: 3 } });
    await vi.waitFor(() =>
      expect(written.slice(1)).toEqual([
        { rootId: "a", event: "merged" },
        { rootId: "b", event: "released" },
      ]),
    );
    edit("b", { title: "renamed" });
    await watcher.settled();
    expect(written).toHaveLength(3);
    watcher.stop();
  });

  it("skips roots that are not feature roots of a driver", async () => {
    const { put, written, watcher } = world([]);
    await watcher.settled();
    put("plain", head("plain", { featureOf: undefined }));
    put("x", head("x", { lead: undefined, featureBranch: undefined }));
    await watcher.settled();
    expect(written).toEqual([]);
    watcher.stop();
  });
});
