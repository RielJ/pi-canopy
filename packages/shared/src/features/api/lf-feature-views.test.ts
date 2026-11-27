/** LF.12: the loop-factory fields on root and chat-list rows, and the resolve-integration route. */
import { describe, expect, it } from "vitest";
import { defaultRunSettingsView } from "../threads/run-settings";
import { apiRoutes } from "./endpoints";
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

describe("feature, driver and pendingCompletion (FR-I6, FR-I12, FR-I11)", () => {
  it("parses a feature root's feature, with and without the optional parts", () => {
    const feature = {
      of: "7",
      branch: "canopy/feat-login",
      mergeState: "none",
      progress: { done: 0, total: 0, needsYou: 0 },
    };
    expect(RootSummarySchema.parse({ ...root, feature }).feature).toEqual(feature);
    const conflict = {
      ...feature,
      mergeState: "conflict",
      conflictFiles: ["a.txt"],
      cleanup: "offered",
    };
    expect(RootSummarySchema.parse({ ...root, feature: conflict }).feature).toEqual(conflict);
    expect(
      RootSummarySchema.safeParse({ ...root, feature: { ...feature, mergeState: "open" } }).success,
    ).toBe(false);
    expect(
      RootSummarySchema.safeParse({ ...root, feature: { ...feature, branch: "" } }).success,
    ).toBe(false);
  });

  it("parses a driver's fields and progress", () => {
    const before = { waves: 0, autoWake: true };
    expect(ChatListItemSchema.parse({ ...chat, driver: before }).driver).toEqual(before);
    const launched = {
      featureRootId: "9",
      waves: 2,
      autoWake: false,
      progress: { done: 1, total: 3, needsYou: 1 },
    };
    expect(ChatListItemSchema.parse({ ...chat, driver: launched }).driver).toEqual(launched);
    expect(
      ChatListItemSchema.safeParse({ ...chat, driver: { ...before, waves: -1 } }).success,
    ).toBe(false);
    expect(ChatListItemSchema.safeParse({ ...chat, driver: { waves: 0 } }).success).toBe(false);
  });

  it("parses a pending Feature complete card and refuses an empty summary", () => {
    expect(
      ChatListItemSchema.parse({ ...chat, pendingCompletion: { summary: "Shipped" } })
        .pendingCompletion,
    ).toEqual({ summary: "Shipped" });
    expect(
      ChatListItemSchema.safeParse({ ...chat, pendingCompletion: { summary: "" } }).success,
    ).toBe(false);
  });
});

describe("resolveIntegration (FR-M2)", () => {
  it("is POST /threads/:id/resolve-integration with a requestId and answers the sha", () => {
    const route = apiRoutes.resolveIntegration;
    expect(`${route.method} ${route.path}`).toBe("POST /threads/:id/resolve-integration");
    const requestId = "resolve-1";
    expect(route.body.parse({ requestId })).toEqual({ requestId });
    expect(route.body.safeParse({}).success).toBe(false);
    expect(route.response.parse({ sha: "abc" })).toEqual({ sha: "abc" });
    expect(route.response.safeParse({ sha: "" }).success).toBe(false);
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
