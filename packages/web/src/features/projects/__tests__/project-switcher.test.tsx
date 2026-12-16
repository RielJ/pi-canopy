import type { ProjectView } from "@pi-canopy/shared/contract/projects/project";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectSwitcher } from "../project-switcher";
import { projectSubtitle, repoState } from "../project-switcher-labels";
import { projectsQueryKey } from "../queries";

function project(view: Pick<ProjectView, "id" | "name" | "lastUsedAt"> & Partial<ProjectView>) {
  return {
    path: `/repos/${view.id}`,
    baseBranch: "main",
    createdAt: 0,
    branch: "main",
    shortSha: "cb00f36c",
    needsYou: 0,
    pathMissing: false,
    ...view,
  } satisfies ProjectView;
}

function renderSwitcher(projects: ProjectView[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queryClient.setQueryData(projectsQueryKey, { projects });
  const onPick = vi.fn<(id: string) => void>();
  const onAddProject = vi.fn<() => void>();
  render(
    <QueryClientProvider client={queryClient}>
      <ProjectSwitcher activeProjectId="p-a" onPick={onPick} onAddProject={onAddProject} />
    </QueryClientProvider>,
  );
  return { onPick, onAddProject };
}

describe("ProjectSwitcher (FR-U4)", () => {
  it("lists projects by last use, with needs-you counts and a missing-path marker", async () => {
    const user = userEvent.setup();
    const { onPick, onAddProject } = renderSwitcher([
      project({ id: "p-a", name: "Alpha", lastUsedAt: 1, needsYou: 4 }),
      project({ id: "p-b", name: "Beta", lastUsedAt: 3, needsYou: 2 }),
      project({
        id: "p-c",
        name: "Gamma",
        lastUsedAt: 2,
        pathMissing: true,
        branch: null,
        shortSha: null,
      }),
    ]);
    const rows = within(screen.getByRole("list", { name: "Projects" })).getAllByRole("button");
    expect(rows.map((row) => row.querySelector(".font-medium")?.textContent)).toEqual([
      "Beta",
      "Gamma",
      "Alpha",
    ]);
    expect(rows[0]?.textContent).toContain("2 need you");
    expect(rows[1]?.textContent).toContain("Missing");
    // The title is the name, so the subtitle carries only the repo state, or the missing path.
    expect(rows[0]?.textContent).toContain("main · cb00f36c");
    expect(rows[0]?.textContent).not.toContain("Beta ·");
    expect(rows[1]?.textContent).toContain("/repos/p-c");
    // The current project carries no dot: the user is already there (FR-P5).
    expect(rows[2]?.getAttribute("aria-current")).toBe("true");
    expect(rows[2]?.textContent).not.toContain("need");

    await user.click(rows[0]!);
    expect(onPick).toHaveBeenCalledWith("p-b");
    await user.click(screen.getByRole("button", { name: "Add project" }));
    expect(onAddProject).toHaveBeenCalledOnce();
  });

  it("says what to do when there are no projects", () => {
    renderSwitcher([]);
    expect(screen.queryByRole("list", { name: "Projects" })).toBeNull();
    expect(screen.getByText(/No projects yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add project" })).toBeTruthy();
  });
});

describe("repoState", () => {
  it("joins branch and sha without the name", () => {
    const base = { branch: "master", shortSha: "cb00f36c", pathMissing: false };
    expect(repoState(base)).toBe("master · cb00f36c");
    expect(repoState({ ...base, branch: null })).toBe("cb00f36c");
    expect(repoState({ ...base, pathMissing: true })).toBe("path missing");
  });
});

describe("projectSubtitle", () => {
  it("joins name, branch and sha, skipping what is null", () => {
    const base = { name: "Ship", branch: "master", shortSha: "cb00f36c", pathMissing: false };
    expect(projectSubtitle(base)).toBe("Ship · master · cb00f36c");
    expect(projectSubtitle({ ...base, branch: null })).toBe("Ship · cb00f36c");
    expect(projectSubtitle({ ...base, pathMissing: true, branch: null, shortSha: null })).toBe(
      "Ship · path missing",
    );
  });
});
