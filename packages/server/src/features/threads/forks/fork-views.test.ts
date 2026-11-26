/** `forkGroupViews` over a fake projection (FR-8, W10.5). */
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ForkGroup } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { IDLE_RUNTIME } from "../lifecycle/derive-status";
import { forkGroupViews } from "./fork-views";
import type { ProjectedThread } from "../views/projection";

function doc(overrides: Partial<ThreadDoc>): ThreadDoc {
  return {
    kind: "side_quest",
    title: "t",
    rootId: "1",
    parentId: "1",
    forkGroupId: "g1",
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "draft",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...overrides,
  };
}

function isConversationId(value: number): value is ConversationId {
  return Number.isSafeInteger(value) && value > 0;
}

function row(id: string, overrides: Partial<ThreadDoc>): ProjectedThread {
  const conversationId = Number(id);
  if (!isConversationId(conversationId)) throw new Error(`not a conversation id: ${id}`);
  return {
    id,
    conversationId,
    doc: doc(overrides),
    messageCount: 0,
    lastActivityAt: 0,
    model: undefined,
  };
}

describe("forkGroupViews waitsOn (W10.5)", () => {
  it("lists each live dependency with its title in dependsOn order, siblings or not", () => {
    // Root 1 has branches 2 and 3 in group g1; 4 is a branch of 3 (a non-sibling of 2); 5 is
    // deleted. Branch 2 depends on 4, 3, 5 and an id the projection does not hold.
    const rows = [
      row("1", { kind: "head", parentId: null, forkGroupId: null, title: "Root" }),
      row("2", { title: "Wire API", dependsOn: ["4", "3", "5", "99"] }),
      row("3", { title: "Schema" }),
      row("4", { parentId: "3", forkGroupId: "g2", title: "Migrations" }),
      row("5", { title: "Gone", deletedAt: 1 }),
    ];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const group: ForkGroup = {
      id: "g1",
      anchorEntryId: "10",
      branchIds: ["2", "3"],
      state: "open",
      createdAt: 0,
    };
    const views = forkGroupViews(
      {
        forkGroups: (id) => (id === "1" ? [group] : []),
        thread: (id) => byId.get(id),
        status: (id) => (byId.has(id) ? { kind: "ready" } : undefined),
        runtime: () => IDLE_RUNTIME,
      },
      "1",
    );
    const waitsOn = Object.fromEntries(
      (views[0]?.branches ?? []).map((branch) => [branch.id, branch.waitsOn]),
    );
    expect(waitsOn).toEqual({
      "2": [
        { id: "4", title: "Migrations" },
        { id: "3", title: "Schema" },
      ],
      "3": [],
    });
  });
});

describe("forkGroupViews replacedBy (thread-structure FR-R4)", () => {
  it("links a dropped branch to the live fresh branch that replaced it", () => {
    const rows = [
      row("1", { kind: "head", parentId: null, forkGroupId: null, title: "Root" }),
      row("2", { title: "Waiter", lifecycle: "dropped", replacedBy: "3" }),
      row("3", { title: "Waiter again", replaces: "2" }),
      row("4", { title: "Other", lifecycle: "dropped", replacedBy: "5" }),
      row("5", { title: "Gone", deletedAt: 1 }),
    ];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const group: ForkGroup = {
      id: "g1",
      anchorEntryId: "10",
      branchIds: ["2", "3", "4"],
      state: "open",
      createdAt: 0,
    };
    const views = forkGroupViews(
      {
        forkGroups: (id) => (id === "1" ? [group] : []),
        thread: (id) => byId.get(id),
        status: (id) => (byId.has(id) ? { kind: "ready" } : undefined),
        runtime: () => IDLE_RUNTIME,
      },
      "1",
    );
    const replacedBy = (views[0]?.branches ?? []).map((branch) => [branch.id, branch.replacedBy]);
    expect(replacedBy).toEqual([
      ["2", { id: "3", title: "Waiter again" }],
      ["3", undefined],
      ["4", undefined],
    ]);
  });
});
