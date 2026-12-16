import { renderInProject, TEST_PROJECT_ID } from "@/test/project-router";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TreeMilestoneRow } from "../tree-milestone-row";

describe("TreeMilestoneRow (multi-tree Grow FR-V5)", () => {
  it("shows the milestone and links to the tree's HEAD, with no buttons", async () => {
    renderInProject(<TreeMilestoneRow rootId="root-a" title="Schema" text="Schema merged." />);
    expect(await screen.findByText(/Schema merged\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Schema" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-a/t/root-a`,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
