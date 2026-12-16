import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { forksMessage, type ForkMockState } from "../fork-mock";

function thread(item: Pick<ChatListItem, "id" | "title" | "status"> & Partial<ChatListItem>) {
  return {
    rootId: "r",
    parentId: "p",
    kind: "fork",
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 0,
    ...item,
  } satisfies ChatListItem;
}

function state(threads: ChatListItem[], summaries: Record<string, string>): ForkMockState {
  return {
    threads,
    threadViews: {},
    forkGroups: [
      { id: "g", parentId: "p", anchorEntryId: "1", state: "open", branchIds: ["a", "b", "c"] },
    ],
    forkCalls: [],
    splitMs: 0,
    splitFailures: 0,
    completeMs: 0,
    summaries,
  };
}

describe("forksMessage", () => {
  it("derives summary, canReopen, pulled and waitsOn from the mock state", () => {
    const message = forksMessage(
      state(
        [
          thread({
            id: "p",
            title: "Parent",
            kind: "head",
            parentId: null,
            status: { kind: "idle" },
            pulledFrom: ["b"],
          }),
          thread({ id: "a", title: "A", status: { kind: "done" }, lifecycle: "completed" }),
          thread({ id: "b", title: "B", status: { kind: "done" }, lifecycle: "completed" }),
          thread({
            id: "c",
            title: "C",
            status: { kind: "discussing" },
            dependsOn: ["a", "gone", "b"],
          }),
        ],
        { a: "A's summary.", c: "Not done, so not shown." },
      ),
      "p",
    );
    const [a, b, c] = message.groups[0]?.branches ?? [];
    expect(a).toMatchObject({ summary: "A's summary.", canReopen: true, pulled: false });
    expect(b).toMatchObject({ canReopen: true, pulled: true });
    expect(b?.summary).toBeUndefined();
    expect(c).toMatchObject({
      canReopen: false,
      pulled: false,
      waitsOn: [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
      ],
    });
    expect(c?.summary).toBeUndefined();
  });
});
