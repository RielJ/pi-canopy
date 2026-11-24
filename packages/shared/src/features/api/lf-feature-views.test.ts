/** LF.12: the loop-factory fields on root and chat-list rows, and the resolve-integration route. */
import { describe, expect, it } from "vitest";
import { defaultRunSettingsView } from "../threads/run-settings";
import { ChatListItemSchema, RootSummarySchema } from "./views";

const root = {
  id: "r1",
  title: "Root",
  repo: { path: "/home/u/repo", baseBranch: "main", baseSha: "abc123" },
  createdAt: 1,
  lastActivityAt: 2,
  baseShortSha: "abc123",
  threadCount: 1,
  statusCounts: { idle: 1 },
};
const chat = {
  id: "t1",
  rootId: "r1",
  parentId: "r1",
  kind: "fork",
  title: "Driver",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 4,
  status: { kind: "discussing" },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: 2,
};

describe("row fields without the LF additions", () => {
  it("parses a root and a chat row that carry none of them", () => {
    expect(RootSummarySchema.parse(root)).toEqual(root);
    expect(ChatListItemSchema.parse(chat)).toEqual(chat);
  });
});

describe("projectId (AC-P1)", () => {
  it("parses on roots and chat rows, and refuses an empty id", () => {
    expect(RootSummarySchema.parse({ ...root, projectId: "p1" }).projectId).toBe("p1");
    expect(ChatListItemSchema.parse({ ...chat, projectId: "p1" }).projectId).toBe("p1");
    expect(RootSummarySchema.safeParse({ ...root, projectId: "" }).success).toBe(false);
    expect(ChatListItemSchema.safeParse({ ...chat, projectId: "" }).success).toBe(false);
  });
});
