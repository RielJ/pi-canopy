import type { GraphState } from "@/features/sync/graph-store";
import { graphNode } from "@/mocks/graph-mock";
import { renderInProject, testThreadHref } from "@/test/project-router";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NodeMessageRow } from "../node-message-row";

const NODES = new Map([
  ["5899", graphNode("5899", { title: "03 Checkpoints and ETAs", shortId: "5899" })],
]);

vi.mock("@/features/sync/sync-provider", () => ({
  useGraphSubscription: () => ({}),
  useGraphState: <T,>(_graph: unknown, select: (state: GraphState) => T): T =>
    select({
      nodes: NODES,
      edges: new Map(),
      trees: new Map(),
      topology: 0,
      loaded: true,
      error: undefined,
      nextRows: [],
    }),
}));

describe("NodeMessageRow", () => {
  it("shows an answered ask's answerer as a link and its answer while closed", async () => {
    const { router } = renderInProject(
      <NodeMessageRow
        message={{
          label: "Asked the owner of frontend/src/app/plan-page.tsx",
          text: "May I add `position_at`?",
          answer: "Yes, add it.",
          answeredBy: {
            kind: "node",
            shortId: "5899",
            title: "03 Checkpoints and ETAs",
            fromRecords: false,
          },
        }}
      />,
    );
    await waitFor(() => expect(router.state.status).toBe("idle"));
    expect(await screen.findByText("Yes, add it.")).toBeVisible();
    expect(screen.getByText(/Answered by/)).toBeVisible();
    const link = screen.getByRole("link", { name: "03 Checkpoints and ETAs" });
    expect(link).toHaveAttribute("href", testThreadHref("r1", "5899"));
    // The question opens on demand.
    expect(screen.queryByText("position_at")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Question/ }));
    expect(await screen.findByText("position_at")).toBeVisible();
  });

  it("keeps a send closed to its text, with no answer line", async () => {
    const { router } = renderInProject(
      <NodeMessageRow message={{ label: "Sent to the parent", text: "FYI: tests are red." }} />,
    );
    await waitFor(() => expect(router.state.status).toBe("idle"));
    expect(await screen.findByRole("button", { name: /Text/ })).toBeVisible();
    expect(screen.queryByText("FYI: tests are red.")).toBeNull();
    expect(screen.queryByText(/Answered/)).toBeNull();
  });
});
