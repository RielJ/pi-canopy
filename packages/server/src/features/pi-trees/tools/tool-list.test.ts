/**
 * The pi role matrix (option1-rewrite.md slice 32): for every role, the canopy tools a pi node is
 * offered and the pi tools it is not. The Durable matrix is `runs/role-matrix.test.ts`.
 */
import { THREAD_ROLES, type ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { describe, expect, it } from "vitest";
import { createTaskTools } from "@/features/tasks/task-tools";
import { createPiToolList, SUBAGENT_TOOLS } from "./tool-list";

const tasks = createTaskTools({
  service: () => {
    throw new Error("not called");
  },
});
const list = createPiToolList({ tasks: () => tasks });

const MESSAGING = ["ask", "message_node", "reply", "report"];
const TASKS = tasks.map((tool) => tool.name);
const LEAD = ["list_nodes", "move_node", "propose_children", "remove_node", "update_node"];

const OFFERED: Readonly<Record<ThreadRole, readonly string[]>> = {
  improve_head: [...MESSAGING, ...TASKS],
  driver: [...MESSAGING, ...TASKS],
  feature_head: [...MESSAGING, ...TASKS, ...LEAD],
  plain_root: [...MESSAGING, ...TASKS, ...LEAD],
  sub_head: [...MESSAGING, ...TASKS, ...LEAD],
  helper: [...MESSAGING, ...TASKS],
  feature_build: [...MESSAGING, ...TASKS],
  plain_discuss: [...MESSAGING, ...TASKS],
  plain_build: [...MESSAGING, ...TASKS],
};

describe("pi tool list", () => {
  it("offers the task tools", () => {
    expect(TASKS).toEqual(
      expect.arrayContaining(["search_tasks", "file_task", "update_task", "take_task"]),
    );
  });

  it.each(THREAD_ROLES)("offers a %s node exactly its canopy tools", (role) => {
    const names = list.canopyTools(role).map((tool) => tool.name);
    expect({ role, names: names.toSorted() }).toEqual({ role, names: OFFERED[role].toSorted() });
    expect(new Set(names).size).toBe(names.length);
  });

  it("hides the subagent tools below the HEAD only", () => {
    const head = list.policy({ role: "feature_head", parentId: undefined, cwd: "/w" });
    expect(head.hiddenTools).toEqual([]);
    for (const role of ["sub_head", "feature_build", "helper"] as const) {
      const child = list.policy({ role, parentId: "pt_head", cwd: "/w" });
      expect({ role, hidden: child.hiddenTools }).toEqual({ role, hidden: [...SUBAGENT_TOOLS] });
      expect(child.hiddenTools).not.toContain("plan_multi");
      expect(child.hiddenTools).not.toContain("review_multi");
    }
  });

  it("lets every role write in its worktree except the Improve root and its drivers", () => {
    const writes = THREAD_ROLES.filter(
      (role) => list.policy({ role, parentId: undefined, cwd: "/w" }).writes,
    );
    expect(writes.toSorted()).toEqual(
      THREAD_ROLES.filter((role) => role !== "improve_head" && role !== "driver").toSorted(),
    );
    expect(list.policy({ role: "feature_build", parentId: "pt_1", cwd: "/w" })).toMatchObject({
      root: "/w",
      maxTurns: 30,
    });
  });
});
