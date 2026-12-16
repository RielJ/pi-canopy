/** Tracker FR-G2: a card reads its task from the page's card-task store, so a change updates it. */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createStore } from "zustand";
import { CardTasksContext, useCardTask, type CardTask } from "../card-task";

function Probe({ taskId }: { taskId: string | undefined }) {
  const task = useCardTask(taskId);
  return <p>{task === undefined ? "none" : `${task.kind} ${task.unblocks}`}</p>;
}

function cardTasks(entries: [string, CardTask][]) {
  return createStore<ReadonlyMap<string, CardTask>>()(() => new Map(entries));
}

describe("useCardTask", () => {
  it("reads kind and unblocks by id, and follows a change to the store", () => {
    const store = cardTasks([["task-4", { kind: "bug", unblocks: 1 }]]);
    render(
      <CardTasksContext value={store}>
        <Probe taskId="task-4" />
      </CardTasksContext>,
    );
    expect(screen.getByText("bug 1")).toBeVisible();
    act(() => store.setState(new Map([["task-4", { kind: "bug", unblocks: 0 }]]), true));
    expect(screen.getByText("bug 0")).toBeVisible();
  });

  it.each([["task-x"], [undefined]])("is undefined for task %s", (taskId) => {
    render(
      <CardTasksContext value={cardTasks([])}>
        <Probe taskId={taskId} />
      </CardTasksContext>,
    );
    expect(screen.getByText("none")).toBeVisible();
  });

  it("is undefined with no provider (a canvas on its own)", () => {
    render(<Probe taskId="task-4" />);
    expect(screen.getByText("none")).toBeVisible();
  });
});
