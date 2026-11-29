import { THREAD_ROLES } from "@pi-canopy/shared/threads/thread-role";
import { describe, expect, it } from "vitest";
import {
  agentFor,
  BUILD_EXTENSION,
  CANOPY_EXTENSION,
  DRIVER_EXTENSION,
  FEATURE_HEAD_EXTENSION,
  TREE_LEAD_EXTENSION,
} from "./agent-for";

describe("agentFor (tree-roles FR-T2)", () => {
  it("removes the role extensions each role does not get, in a Discuss run", () => {
    const kept = (role: (typeof THREAD_ROLES)[number]) => {
      const { add, remove } = agentFor({ role, run: "discuss" }).extensions;
      expect(add).toEqual([]);
      return [TREE_LEAD_EXTENSION, FEATURE_HEAD_EXTENSION, DRIVER_EXTENSION].filter(
        (name) => !remove.includes(name),
      );
    };
    expect(Object.fromEntries(THREAD_ROLES.map((role) => [role, kept(role)]))).toEqual({
      improve_head: [],
      driver: [DRIVER_EXTENSION],
      feature_head: [TREE_LEAD_EXTENSION, FEATURE_HEAD_EXTENSION],
      plain_root: [],
      sub_head: [TREE_LEAD_EXTENSION],
      helper: [],
      feature_build: [],
      plain_discuss: [],
      plain_build: [],
    });
  });

  it("a build run adds Build tools, drops Discuss tools and keeps the role's own", () => {
    expect(agentFor({ role: "feature_head", run: "build" }).extensions).toEqual({
      add: [BUILD_EXTENSION],
      remove: [CANOPY_EXTENSION, DRIVER_EXTENSION],
    });
    expect(agentFor({ role: "feature_build", run: "build" }).extensions).toEqual({
      add: [BUILD_EXTENSION],
      remove: [CANOPY_EXTENSION, TREE_LEAD_EXTENSION, FEATURE_HEAD_EXTENSION, DRIVER_EXTENSION],
    });
  });

  it("offers write_summary and roll_up together, roll_up only to tree leads (FR-T4, AC-12)", () => {
    const deferred = ["write_summary", "roll_up"] as const;
    expect(agentFor({ role: "sub_head", run: "discuss", deferred }).deferred).toEqual([
      "write_summary",
      "roll_up",
    ]);
    expect(agentFor({ role: "helper", run: "discuss", deferred }).deferred).toEqual([
      "write_summary",
    ]);
  });
});
