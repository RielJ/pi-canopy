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
const tasksOf = (rows: TaskRow[]) =>
  threadTasks(rows)
    .get("node")
    ?.map(({ id }) => id);

it("puts the open task a thread holds first, even after it finished newer ones", () => {
  const done = row({ id: "done", closed: "done", updatedAt: 9 });
  expect(tasksOf([done, row({ id: "open" })])).toEqual(["open", "done"]);
});

it("puts the last one it finished first when none is open", () => {
  const older = row({ id: "older", closed: "done", updatedAt: 1 });
  const newer = row({ id: "newer", closed: "done", updatedAt: 2 });
  expect(tasksOf([older, newer])).toEqual(["newer", "older"]);
});

it("leaves out dropped tasks and ones no thread holds", () => {
  const rows = [row({ id: "dropped", closed: "dropped" }), row({ id: "free", takenBy: null })];
  expect(threadTasks(rows).size).toBe(0);
});
