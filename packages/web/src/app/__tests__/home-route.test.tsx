import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { PHONE_QUERY } from "@/lib/use-media-query";
import { sampleData } from "@/mocks/fixtures";
import { createSettingsMockState } from "@/mocks/settings-mock";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

// jsdom has no matchMedia; these tests are about the wide page, with the preview beside the list.
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});

let stop: (() => void) | undefined;
afterEach(() => {
  cleanup();
  stop?.();
  localStorage.clear();
  vi.unstubAllGlobals();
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

  it("locates a project whose folder moved", async () => {
    localStorage.setItem(LAST_PROJECT_KEY, "p-ship");
    const settings = createSettingsMockState();
    const ship = settings.projects.find(({ id }) => id === "p-ship");
    if (ship === undefined) throw new Error("no Ship");
    ship.pathMissing = true;
    settings.folders.delete(ship.path);
    const { router } = await openHome({ settings });
    // By keyboard: the list around the preview must not take the button's Enter.
    (await screen.findByRole("button", { name: "Locate" })).focus();
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: `Locate ${ship.name}` });
    const input = within(dialog).getByRole("combobox", { name: "Folder path" });
    const use = within(dialog).getByRole("button", { name: "Use this folder" });
    expect(use).toBeDisabled();

    await userEvent.clear(input);
    await userEvent.type(input, "acdash");
    await within(dialog).findByRole("option", { name: /acme-dashboard/ });
    // Enter picks the folder; Home behind the dialog must not take it.
    await userEvent.type(input, "{Enter}");
    await waitFor(() => expect(use).toBeEnabled());
    expect(router.state.location.pathname).toBe("/");
    use.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Locate" })).toBeNull());
    expect(ship.path).toBe("/Users/dev/code/clients/acme-dashboard");
  });

  it("on a phone, offers Locate when a project with a missing folder is tapped", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const settings = createSettingsMockState();
    const ship = settings.projects.find(({ id }) => id === "p-ship");
    if (ship === undefined) throw new Error("no Ship");
    ship.pathMissing = true;
    const { router } = await openHome({ settings });
    await userEvent.click(await screen.findByRole("option", { name: /Folder not found/ }));
    const sheet = await screen.findByRole("dialog", { name: "Folder not found" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Locate" }));
    expect(await screen.findByRole("dialog", { name: `Locate ${ship.name}` })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/");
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
