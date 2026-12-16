/**
 * The pi role matrix (option1-rewrite.md slice 32): for every role, the canopy tools a pi node is
 * offered and the pi tools it is not. The Durable matrix is `runs/role-matrix.test.ts`.
 */
import { THREAD_ROLES, type ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { describe, expect, it } from "vitest";
import { createTaskTools } from "@/features/tasks/task-tools";
import { SUBAGENT_TOOLS } from "./request-tool";
import { createPiToolList } from "./tool-list";

const tasks = createTaskTools({
  service: () => {
    throw new Error("not called");
  },
});
const list = createPiToolList({ tasks: () => tasks });

const MESSAGING = ["ask", "message_node", "reply", "report"];
const TASKS = tasks.map((tool) => tool.name);
const LEAD = ["list_nodes", "move_node", "propose_children", "remove_node", "update_node"];
// Below the root: the subagent tools are hidden, and the node can ask for them.
const CHILD = [...MESSAGING, ...TASKS, "request_tool"];

const OFFERED: Readonly<Record<ThreadRole, readonly string[]>> = {
  improve_head: [...MESSAGING, ...TASKS],
  driver: CHILD,
  feature_head: [...MESSAGING, ...TASKS, ...LEAD],
  plain_root: [...MESSAGING, ...TASKS, ...LEAD],
  sub_head: [...CHILD, ...LEAD],
  helper: CHILD,
  feature_build: CHILD,
  plain_discuss: CHILD,
  plain_build: CHILD,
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

  it("lets roots and build nodes write; the Improve side and Discuss children only read", () => {
    const writes = THREAD_ROLES.filter(
      (role) => list.policy({ role, parentId: undefined, cwd: "/w" }).writes,
    );
    expect(writes.toSorted()).toEqual(
      ["feature_head", "plain_root", "feature_build", "plain_build"].toSorted(),
    );
    expect(list.policy({ role: "feature_build", parentId: "pt_1", cwd: "/w" })).toMatchObject({
      root: "/w",
      maxTurns: 30,
    });
  });

  it("passes a build node's branches to the git guard", () => {
    const git = { baseBranch: "canopy/feat-x", nodeBranch: "pi-canopy/api-abc123" };
    expect(list.policy({ role: "feature_build", parentId: "pt_1", cwd: "/w", git }).git).toEqual(
      git,
    );
    expect(list.policy({ role: "feature_head", parentId: undefined, cwd: "/w" }).git).toBe(
      undefined,
    );
  });
});
