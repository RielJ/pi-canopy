/** Tracker FR-G2: a card reads its task from the page's card-task store, so a change updates it. */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createStore } from "zustand";
import { CardTasksContext, useCardTask, type CardTask } from "../card-task";

function Probe({ threadId }: { threadId: string }) {
  const task = useCardTask(threadId);
  return <p>{task === undefined ? "none" : `${task.kind} ${task.unblocks}`}</p>;
}

function cardTasks(entries: [string, CardTask][]) {
  return createStore<ReadonlyMap<string, CardTask>>()(() => new Map(entries));
}

describe("useCardTask", () => {
  it("reads kind and unblocks by thread, and follows a change to the store", () => {
    const store = cardTasks([["t-auth", { kind: "bug", unblocks: 1, others: 0 }]]);
    render(
      <CardTasksContext value={store}>
        <Probe threadId="t-auth" />
      </CardTasksContext>,
    );
    expect(screen.getByText("bug 1")).toBeVisible();
    act(() => store.setState(new Map([["t-auth", { kind: "bug", unblocks: 0, others: 0 }]]), true));
    expect(screen.getByText("bug 0")).toBeVisible();
  });

  it("is undefined for a thread without a task", () => {
    render(
      <CardTasksContext value={cardTasks([])}>
        <Probe threadId="t-other" />
      </CardTasksContext>,
    );
    expect(screen.getByText("none")).toBeVisible();
  });

  it("is undefined with no provider (a canvas on its own)", () => {
    render(<Probe threadId="t-auth" />);
    expect(screen.getByText("none")).toBeVisible();
  });
});
