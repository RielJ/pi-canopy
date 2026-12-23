import type { GraphState } from "@/features/sync/graph-store";
import { graphNode } from "@/mocks/graph-mock";
import { renderInProject } from "@/test/project-router";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChangedFilesRow } from "../changed-files-row";

const NODES = new Map([["t4", graphNode("t4", { title: "Token refresh", number: 4 })]]);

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

describe("ChangedFilesRow (pi-kit NO-4)", () => {
  it("says one file in one line, with the number of the node that landed it", async () => {
    const files = [{ path: "src/auth.ts", landedBy: { threadId: "t4", title: "Token refresh" } }];
    renderInProject(<ChangedFilesRow files={files} />);
    expect(await screen.findByText("src/auth.ts")).toBeInTheDocument();
    expect(document.body).toHaveTextContent("src/auth.ts changed since you read it (landed by #4)");
  });

  it("names no node when none is known", async () => {
    renderInProject(<ChangedFilesRow files={[{ path: "src/auth.ts" }]} />);
    expect(await screen.findByText("src/auth.ts")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("landed by");
  });

  it("counts several files and folds a long list", async () => {
    const files = ["a", "b", "c", "d"].map((name) => ({ path: `src/${name}.ts` }));
    renderInProject(<ChangedFilesRow files={files} />);
    expect(await screen.findByText("4 files changed since you read them")).toBeInTheDocument();
    expect(screen.getByRole("group")).not.toHaveAttribute("open");
  });
});
