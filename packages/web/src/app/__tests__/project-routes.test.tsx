import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { sampleData } from "@/mocks/fixtures";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { cleanup, screen, waitFor } from "@testing-library/react";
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

  it("redirects an old path to the last project used on this device", async () => {
    localStorage.setItem(LAST_PROJECT_KEY, "p-ship");
    const { router } = open("/chats");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship/terminal/all"));
  });

  it("moves a pre-LF path under the start project, keeping its search", async () => {
    const { router } = open("/chats?archived=true");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/p/${MOCK_PROJECT_ID}/terminal/all`),
    );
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

  it("sends an old path to Home with no project, which adds the first and opens its setup (F29, PS-1)", async () => {
    const { router, mock } = open("/chats", { projects: [] });
    const input = await screen.findByRole("combobox", { name: "Find a project or a folder" });
    expect(router.state.location.pathname).toBe("/");
    await userEvent.type(input, "/Users/dev/code/blog");
    await screen.findByRole("option", { name: /blog/ });
    await userEvent.click(await screen.findByRole("button", { name: "Add project" }));

    await waitFor(() => expect(mock.state.settings.projects).toHaveLength(1));
    const id = mock.state.settings.projects[0]?.id ?? "";
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${id}/setup`));
    expect(await screen.findByRole("heading", { name: "blog" })).toBeTruthy();
  });
});
