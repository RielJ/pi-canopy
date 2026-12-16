import { projectSkillsQueryKey } from "@/features/skills/queries";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { openAddDialog, previewSource, renderAddDialog } from "../render-add-dialog";
import { renameProblem, skillMdBody } from "../skill-preview";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start() {
  const rendered = renderAddDialog("skill");
  server = rendered.server;
  return rendered;
}

describe("skill preview and install (W1, FR-17, FR-18)", () => {
  it("shows one skill's SKILL.md, commit and target, installs it, and refreshes the list", async () => {
    const { state, queryClient } = start();
    queryClient.setQueryData(projectSkillsQueryKey("p1"), { skills: [] });
    const dialog = await openAddDialog();
    await previewSource(dialog, "vercel-labs/agent-skills/react-best-practices");
    expect(within(dialog).getByText("4f9c2a1e8b7d")).toBeVisible();
    expect(
      await within(dialog).findByRole("heading", { name: "react-best-practices" }),
    ).toBeVisible();
    expect(
      within(dialog).getByText("/Users/sam/code/pi-canopy/.pi/skills/react-best-practices"),
    ).toBeVisible();
    // Untrusted markdown: raw HTML never becomes an element.
    expect(dialog.querySelector("script")).toBeNull();
    // Single-skill sources have no checkbox.
    expect(within(dialog).queryByRole("checkbox")).toBeNull();

    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText("Installed")).toBeVisible();
    expect(state.installs[0]?.picks).toEqual([{ name: "react-best-practices" }]);
    expect(queryClient.getQueryState(projectSkillsQueryKey("p1"))?.isInvalidated).toBe(true);
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists every skill of a repo, warns about shadowing, and needs a rename for a clash", async () => {
    const { state } = start();
    const dialog = await openAddDialog();
    await previewSource(dialog, "acme/agent-skills");
    const list = within(dialog).getByRole("list", { name: "Skills" });
    const boxes = within(list).getAllByRole("checkbox");
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["false", "true", "true"]);
    expect(within(list).getByText(/A global skill named code-review exists/)).toBeVisible();

    await userEvent.click(within(list).getByRole("checkbox", { name: "release-notes" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Install 3 skills" }));
    expect(within(list).getByText("Enter a new name.")).toBeVisible();
    expect(state.installs).toHaveLength(0);

    await userEvent.type(
      within(list).getByRole("textbox", { name: "New name" }),
      "release-notes-acme",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Install 3 skills" }));
    expect(await within(dialog).findByText("Installed 3 items")).toBeVisible();
    expect(state.installs[0]?.picks?.[0]).toEqual({
      name: "release-notes",
      rename: "release-notes-acme",
    });
  });

  it("installs a subset in one confirm", async () => {
    const { state } = start();
    const dialog = await openAddDialog();
    await previewSource(dialog, "acme/agent-skills");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "code-review" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText("Installed")).toBeVisible();
    expect(state.installs[0]?.picks).toHaveLength(1);
  });

  it("refuses to install with nothing picked", async () => {
    const { state } = start();
    const dialog = await openAddDialog();
    await previewSource(dialog, "acme/agent-skills");
    for (const name of ["code-review", /incident-response/]) {
      await userEvent.click(within(dialog).getByRole("checkbox", { name }));
    }
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(within(dialog).getByText("Pick at least one skill.")).toHaveAttribute("role", "alert");
    expect(state.installs).toHaveLength(0);
  });

  it("shows the output tail when install fails, and Retry previews again", async () => {
    const { state } = start();
    const dialog = await openAddDialog();
    await previewSource(dialog, "acme/broken-skill");
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText("Install failed")).toBeVisible();
    const output = within(dialog).getByRole("region", { name: "Install output" });
    expect(output).toHaveTextContent("npm error code E404");
    await userEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(await within(dialog).findByRole("list", { name: "Skills" })).toBeVisible();
    expect(state.previews.size).toBe(1);
  });
});

describe("renameProblem", () => {
  const item = {
    name: "release-notes",
    description: "",
    skillMd: "",
    files: [],
    targetPath: "/x",
    clash: "target" as const,
  };
  it.each([
    ["", "Enter a new name."],
    ["release-notes", "Pick a name that is not already installed."],
    ["Release Notes", "Use lowercase letters, digits and hyphens."],
    ["release-notes-2", null],
  ])("%j → %j", (rename, problem) => {
    expect(renameProblem(item, rename)).toBe(problem);
  });
});

it("strips SKILL.md frontmatter", () => {
  expect(skillMdBody("---\nname: a\n---\n# A\n")).toBe("# A\n");
  expect(skillMdBody("# No frontmatter")).toBe("# No frontmatter");
});
