import { sampleTasks } from "@/mocks/fixtures";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { expect, it } from "vitest";
import { threadTasks } from "../thread-tasks";

const row = (fields: Partial<TaskRow> & Pick<TaskRow, "id">): TaskRow => ({
  ...sampleTasks(0)[0]!,
  state: "ready",
  unblocks: 0,
  takenBy: "node",
  closed: null,
  updatedAt: 0,
  ...fields,
});
const taskOf = (rows: TaskRow[]) => threadTasks(rows).get("node")?.id;

it("is the open task a thread holds, even after it finished newer ones", () => {
  expect(taskOf([row({ id: "done", closed: "done", updatedAt: 9 }), row({ id: "open" })])).toBe(
    "open",
  );
});

it("is the last one it finished when none is open", () => {
  const older = row({ id: "older", closed: "done", updatedAt: 1 });
  expect(taskOf([row({ id: "newer", closed: "done", updatedAt: 2 }), older])).toBe("newer");
});

it("leaves out dropped tasks and ones no thread holds", () => {
  const rows = [row({ id: "dropped", closed: "dropped" }), row({ id: "free", takenBy: null })];
  expect(threadTasks(rows).size).toBe(0);
});
