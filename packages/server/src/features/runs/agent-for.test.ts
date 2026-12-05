import { THREAD_ROLES } from "@pi-canopy/shared/threads/thread-role";
import { describe, expect, it } from "vitest";
import {
  agentFor,
  BUILD_EXTENSION,
  CANOPY_EXTENSION,
  DISCUSS_EDIT_EXTENSION,
  DRIVER_EXTENSION,
  FEATURE_BUILD_EXTENSION,
  FEATURE_HEAD_EXTENSION,
  THREAD_PLANNING_EXTENSION,
  TREE_LEAD_EXTENSION,
  withHiddenTools,
} from "./agent-for";

describe("agentFor (tree-roles FR-T2)", () => {
  it("removes the role extensions each role does not get, in a Discuss run", () => {
    const kept = (role: (typeof THREAD_ROLES)[number]) => {
      const { add, remove } = agentFor({ role, edits: false, run: "discuss" }).extensions;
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
    expect(agentFor({ role: "feature_head", edits: false, run: "build" }).extensions).toEqual({
      add: [BUILD_EXTENSION],
      remove: [CANOPY_EXTENSION, DRIVER_EXTENSION],
    });
    // I12: only a feature tree's Build node has a tree branch for tree_sync.
    expect(agentFor({ role: "feature_build", edits: false, run: "build" }).extensions).toEqual({
      add: [BUILD_EXTENSION, FEATURE_BUILD_EXTENSION],
      remove: [
        CANOPY_EXTENSION,
        TREE_LEAD_EXTENSION,
        FEATURE_HEAD_EXTENSION,
        DRIVER_EXTENSION,
        THREAD_PLANNING_EXTENSION,
      ],
    });
  });

  it("removes the planning tools from a feature_build leaf only, in either run", () => {
    const removed = (role: (typeof THREAD_ROLES)[number], run: "discuss" | "build") =>
      agentFor({ role, edits: false, run }).extensions.remove.includes(THREAD_PLANNING_EXTENSION);
    expect(
      Object.fromEntries(
        THREAD_ROLES.map((role) => [role, [removed(role, "discuss"), removed(role, "build")]]),
      ),
    ).toEqual({
      improve_head: [false, false],
      driver: [false, false],
      feature_head: [false, false],
      plain_root: [false, false],
      sub_head: [false, false],
      helper: [false, false],
      feature_build: [true, true],
      plain_discuss: [false, false],
      plain_build: [false, false],
    });
  });

  it("adds discuss-edit to a Discuss run with edits, never to a build run (FR-DE1)", () => {
    expect(agentFor({ role: "sub_head", edits: true, run: "discuss" }).extensions.add).toEqual([
      DISCUSS_EDIT_EXTENSION,
    ]);
    expect(agentFor({ role: "feature_head", edits: true, run: "build" }).extensions.add).toEqual([
      BUILD_EXTENSION,
    ]);
  });

  it("offers write_summary and roll_up together, roll_up only to tree leads (FR-T4, AC-12)", () => {
    const deferred = ["write_summary", "roll_up"] as const;
    expect(agentFor({ role: "sub_head", edits: false, run: "discuss", deferred }).deferred).toEqual(
      ["write_summary", "roll_up"],
    );
    expect(agentFor({ role: "helper", edits: false, run: "discuss", deferred }).deferred).toEqual([
      "write_summary",
    ]);
  });
});

describe("withHiddenTools (tree-roles FR-T5, I23)", () => {
  const dispatcherTools = new Set(["fff_find", "lint_file", "notes"]);
  it("writes the hidden names into remove, keeping add", () => {
    expect(
      withHiddenTools({ add: ["write_summary"] }, { dispatcherTools, hidden: ["notes"] }),
    ).toEqual({ next: { remove: ["notes"], add: ["write_summary"] } });
  });

  it("replaces only the dispatcher's entries in remove", () => {
    const stored = { remove: ["web_fetch", "fff_find"] };
    expect(withHiddenTools(stored, { dispatcherTools, hidden: ["lint_file"] })).toEqual({
      next: { remove: ["web_fetch", "lint_file"] },
    });
  });

  it("changes nothing when the stored list already matches", () => {
    const stored = { remove: ["web_fetch", "lint_file"], add: ["roll_up"] };
    expect(withHiddenTools(stored, { dispatcherTools, hidden: ["lint_file"] })).toBeUndefined();
  });

  it("clears the filter when nothing is left", () => {
    expect(withHiddenTools({ remove: ["notes"] }, { dispatcherTools, hidden: [] })).toEqual({
      next: undefined,
    });
    expect(withHiddenTools(undefined, { dispatcherTools, hidden: [] })).toBeUndefined();
  });

  it("leaves an exact list alone", () => {
    expect(withHiddenTools(["read"], { dispatcherTools, hidden: ["notes"] })).toBeUndefined();
  });
});
