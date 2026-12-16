import { renderInProject, TEST_PROJECT_ID } from "@/test/project-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import { cardStatusText, cardTone, ThreadCard } from "../thread-card";
import { TreeWaitChip } from "../tree-wait-chip";

describe("TreeWaitChip (multi-tree Grow FR-V3)", () => {
  it("names each tree it waits for and links to its HEAD", async () => {
    renderInProject(
      <TreeWaitChip
        wait={{
          status: "waiting",
          trees: [
            { rootId: "root-a", title: "Schema" },
            { rootId: "root-b", title: "API" },
          ],
        }}
      />,
    );
    expect(await screen.findByTestId("tree-wait-chip")).toHaveTextContent(
      "Waiting for Schema, API",
    );
    expect(screen.getByRole("link", { name: "Schema" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-a/t/root-a`,
    );
  });

  it("says which tree closed when blocked", async () => {
    renderInProject(
      <TreeWaitChip wait={{ status: "blocked", trees: [{ rootId: "root-a", title: "Schema" }] }} />,
    );
    expect(await screen.findByTestId("tree-wait-chip")).toHaveTextContent("Blocked: Schema closed");
  });
});

describe("a waiting root HEAD's card", () => {
  const waiting = graphNode("h", {
    title: "Frontend",
    waitsFor: { status: "waiting", trees: [{ rootId: "root-a", title: "Schema" }] },
  });

  it("reads Waiting with a dashed outline, and Blocked in the failed tone", () => {
    expect(cardStatusText(waiting)).toBe("Waiting");
    expect(cardTone(waiting.status, waiting.waitsFor)).toBe("waiting");
    const blocked = { status: "blocked" as const, trees: [{ rootId: "root-a", title: "Schema" }] };
    expect(cardStatusText({ ...waiting, waitsFor: blocked })).toBe("Blocked");
    expect(cardTone(waiting.status, blocked)).toBe("failed");
  });

  it("names the blocking tree in its accessible name", () => {
    render(
      <ThreadCard
        node={waiting}
        emphasis="normal"
        tabbable
        onOpen={() => {}}
        onKeyDown={() => {}}
        onHighlight={() => {}}
      />,
    );
    expect(screen.getByRole("button")).toHaveAccessibleName(
      /^Head Frontend, .*, Waiting for Schema, ID h$/,
    );
  });
});
