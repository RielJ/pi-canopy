import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsPage } from "../settings-page";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderPage(tab: "project" | "global", edit?: (state: SettingsMockState) => void) {
  const state = createSettingsMockState();
  edit?.(state);
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsPage projectId="proj-shop" tab={tab} />
    </QueryClientProvider>,
  );
  return { state };
}

function row(listName: string, name: string) {
  const list = screen.getByRole("list", { name: listName });
  const label = within(list).getByText(name, { selector: "label" });
  const item = label.closest("li");
  if (item === null) throw new Error(`no row for ${name}`);
  return within(item);
}

describe("Skills section", () => {
  it("writes the project's skills switch and shows that the project decides", async () => {
    const { state } = renderPage("project");
    const design = await screen.findByRole("switch", { name: "design" });
    expect(design).toBeChecked();
    expect(row("Skills", "design").getByText("On by default.")).toBeInTheDocument();

    await userEvent.click(design);
    await waitFor(() =>
      expect(state.projectSettings.get("proj-shop")?.skills).toEqual({ design: false }),
    );
    expect(screen.getByRole("switch", { name: "design" })).not.toBeChecked();
    expect(row("Skills", "design").getByText("Set off for this project.")).toBeInTheDocument();

    await userEvent.click(row("Skills", "design").getByRole("button", { name: /global/ }));
    await waitFor(() => expect(state.projectSettings.get("proj-shop")?.skills).toEqual({}));
    expect(screen.getByRole("switch", { name: "design" })).toBeChecked();
  });

  it("keeps every flip when two switches change before the first write lands", async () => {
    const { state } = renderPage("project");
    await userEvent.click(await screen.findByRole("switch", { name: "design" }));
    await userEvent.click(screen.getByRole("switch", { name: "tdd" }));
    await waitFor(() =>
      expect(state.projectSettings.get("proj-shop")?.skills).toEqual({
        design: false,
        tdd: false,
      }),
    );
  });

  it("shows a global switch as the one that applies until the project overrides it", async () => {
    renderPage("project", (state) => {
      state.global = { ...state.global, skills: { tdd: false } };
    });
    expect(await screen.findByRole("switch", { name: "tdd" })).not.toBeChecked();
    expect(row("Skills", "tdd").getByText("Global setting: off.")).toBeInTheDocument();
  });

  it("writes the global file from the Global tab", async () => {
    const { state } = renderPage("global");
    await userEvent.click(await screen.findByRole("switch", { name: "tdd" }));
    await waitFor(() => expect(state.global.skills).toEqual({ tdd: false }));
    expect(state.projectSettings.get("proj-shop")?.skills).toEqual({});
  });

  it("badges a missing skill and lists the ignored duplicates", async () => {
    renderPage("project");
    await screen.findByRole("switch", { name: "release-notes" });
    expect(row("Skills", "release-notes").getByText("Missing")).toBeInTheDocument();
    expect(row("Skills", "tdd").queryByText("Missing")).not.toBeInTheDocument();
    const duplicates = screen.getByRole("list", { name: "Ignored duplicates" });
    expect(within(duplicates).getByText(/\.agents\/skills\/tdd/)).toBeInTheDocument();
  });
});

describe("Extensions section", () => {
  it("shows each extension's level, its skipped calls, and an off-by-default switch", async () => {
    renderPage("project");
    const guard = await screen.findByRole("switch", { name: "guard" });
    expect(guard).not.toBeChecked();
    expect(row("Extensions", "guard").getByText("Supported")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("Partial")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("registerShortcut")).toBeInTheDocument();
    expect(row("Extensions", "status-line").getByText("Unsupported")).toBeInTheDocument();
    expect(screen.getByText(/Changes apply to new threads\./)).toBeInTheDocument();
  });

  it("tells the user to restart when an enabled extension's tools are not loaded (F19)", async () => {
    renderPage("project", (state) => {
      state.extensions = state.extensions.map((extension) =>
        extension.id === "todo" ? { ...extension, toolsNeedRestart: true } : extension,
      );
    });
    await screen.findByRole("switch", { name: "todo" });
    expect(
      row("Extensions", "todo").getByText("Restart the server to load its tools."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Restart the server to load its tools.")).toHaveLength(1);
  });

  it("writes the project's extensions switch", async () => {
    const { state } = renderPage("project");
    await userEvent.click(await screen.findByRole("switch", { name: "guard" }));
    await waitFor(() =>
      expect(state.projectSettings.get("proj-shop")?.extensions).toEqual({ guard: true }),
    );
  });
});
