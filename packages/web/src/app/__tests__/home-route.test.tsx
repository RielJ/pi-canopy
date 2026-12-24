import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { sampleData } from "@/mocks/fixtures";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

// jsdom has no matchMedia; these tests are about the wide page, with the preview beside the list.
beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterAll(() => vi.unstubAllGlobals());

let stop: (() => void) | undefined;
afterEach(() => {
  cleanup();
  stop?.();
  localStorage.clear();
});

async function openHome(api: Parameters<typeof renderApp>[0]["api"] = {}) {
  const data = sampleData(Date.now());
  const app = renderApp({
    path: "/",
    api: { signedIn: true, roots: data.roots, threads: data.threads, ...api },
  });
  stop = () => app.server.close();
  const input = await screen.findByRole("combobox", { name: "Find a project or a folder" });
  return { ...app, input };
}

const highlighted = () => screen.queryByRole("option", { selected: true })?.textContent;

describe("Home", () => {
  it("starts on the project used last on this device, and Enter opens it", async () => {
    localStorage.setItem(LAST_PROJECT_KEY, "p-ship");
    const { router, input } = await openHome();
    await waitFor(() => expect(highlighted()).toMatch(/^Ship/));
    await userEvent.type(input, "{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship"));
  });

  it("finds a project by its name, and Escape brings the whole list back", async () => {
    const { input } = await openHome();
    await screen.findByRole("option", { name: /^pi-canopy/ });
    await userEvent.type(input, "ship");
    await waitFor(() => expect(highlighted()).toMatch(/^Ship/));
    expect(screen.queryByRole("option", { name: /^pi-canopy/ })).toBeNull();
    await userEvent.type(input, "{Escape}");
    expect(await screen.findByRole("option", { name: /^pi-canopy/ })).toBeTruthy();
  });

  it("starts a new session in the highlighted project with Ctrl+Enter", async () => {
    localStorage.setItem(LAST_PROJECT_KEY, "p-ship");
    const { router, input } = await openHome();
    await waitFor(() => expect(highlighted()).toMatch(/^Ship/));
    await userEvent.type(input, "{Control>}{Enter}{/Control}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship/terminal/new"));
  });

  it("reaches Add project with Tab from a folder that is a git repository", async () => {
    const { input } = await openHome();
    await userEvent.type(input, "/Users/dev/code/blog");
    await waitFor(() => expect(highlighted()).toMatch(/^blog/));
    const add = await screen.findByRole("button", { name: "Add project" });
    for (let presses = 0; presses < 3 && document.activeElement !== add; presses++) {
      await userEvent.tab();
    }
    expect(add).toHaveFocus();
  });

  it("looks inside a folder that is not a git repository", async () => {
    const { input } = await openHome();
    await userEvent.type(input, "/Users/dev/");
    await screen.findByRole("option", { name: /^code/ });
    await userEvent.click(screen.getByRole("option", { name: /^code/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Look inside" }));
    expect(input).toHaveValue("/Users/dev/code/");
    expect(await screen.findByRole("option", { name: /^blog/ })).toBeTruthy();
  });
});
