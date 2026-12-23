import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { sampleData } from "@/mocks/fixtures";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

let stop: (() => void) | undefined;
afterEach(() => {
  cleanup();
  stop?.();
  vi.unstubAllEnvs();
  localStorage.clear();
});

function open(path: string, api: Parameters<typeof renderApp>[0]["api"] = {}) {
  const app = renderApp({ path, api: { signedIn: true, ...api } });
  stop = () => app.server.close();
  return app;
}

describe("project routes (FR-P4)", () => {
  it("opens the settings of every listed project", async () => {
    open(`/p/${MOCK_PROJECT_ID}/settings`);
    expect(await screen.findByDisplayValue("pi-canopy")).toBeTruthy();
    expect(screen.queryByText("No such project.")).toBeNull();
  });

  it("redirects / to the most recently used project", async () => {
    const { router } = open("/");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${MOCK_PROJECT_ID}`));
  });

  it("redirects / to the last project used on this device", async () => {
    localStorage.setItem(LAST_PROJECT_KEY, "p-ship");
    const { router } = open("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship"));
  });

  it("moves a pre-LF path under the start project, keeping its search", async () => {
    const { router } = open("/chats?archived=true");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${MOCK_PROJECT_ID}/chats`));
    expect(router.state.location.search).toEqual({ archived: true });
  });

  it.each(["/demo/chats", "/demo/p/p-ship/r/root-canopy"])(
    "keeps the demo build's base path when it redirects %s",
    async (path) => {
      vi.stubEnv("BASE_URL", "/demo/");
      const { router } = open(path, sampleData(Date.now()));
      await waitFor(() =>
        expect(router.history.location.pathname).toMatch(
          new RegExp(`^/demo/p/${MOCK_PROJECT_ID}/(chats|r/root-canopy)`),
        ),
      );
    },
  );

  it("remembers the opened project and bumps its last use", async () => {
    const { mock } = open("/p/p-ship/chats");
    await waitFor(() => expect(localStorage.getItem(LAST_PROJECT_KEY)).toBe("p-ship"));
    await waitFor(() =>
      expect(mock.state.projectPatches).toContainEqual({ id: "p-ship", touch: true }),
    );
  });

  it("shows not found for an unknown project", async () => {
    open("/p/nope/chats");
    expect(await screen.findByRole("heading", { name: "Project not found" })).toBeTruthy();
  });

  it("offers Add project when there is no project", async () => {
    open("/", { projects: [] });
    // Add project opens at once; the modal hides the page behind it.
    expect(await screen.findByRole("dialog", { name: "Add project" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Add your first project", hidden: true }),
    ).toBeTruthy();
  });

  it("shows the setup step for the first project, then redirects (F29)", async () => {
    const { router, mock } = open("/chats", { projects: [] });
    const dialog = await screen.findByRole("dialog", { name: "Add project" });
    const input = within(dialog).getByRole("combobox", { name: "Folder path" });
    await userEvent.clear(input);
    await userEvent.type(input, "/Users/dev/code/blog");
    await within(dialog).findByText("Git repository.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add project" }));

    // The added project lists at once, but the redirect waits for the setup step.
    const setup = await screen.findByRole("dialog", { name: "Set up blog" });
    await waitFor(() => expect(mock.state.settings.projects).toHaveLength(1));
    expect(router.state.location.pathname).toBe("/chats");

    await userEvent.click(within(setup).getByRole("button", { name: "Skip" }));
    const id = mock.state.settings.projects[0]?.id ?? "";
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${id}/chats`));
  });
});
