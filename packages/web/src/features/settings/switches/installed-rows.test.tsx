import { useRestartNeeded } from "@/features/settings/installs/restart/restart-store";
import { createMockApi } from "@/mocks/handlers";
import {
  addManagedFixtures,
  createInstallsManageMockState,
  installsManageHandlers,
  type InstallsManageMockState,
} from "@/mocks/installs-manage-mock";
import { createSettingsMockState } from "@/mocks/settings-mock";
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
  useRestartNeeded.setState({ needed: false });
});

function renderPage(tab: "project" | "global", edit?: (state: InstallsManageMockState) => void) {
  const settings = createSettingsMockState();
  addManagedFixtures(settings);
  const state = createInstallsManageMockState(settings);
  edit?.(state);
  server = setupServer(
    ...installsManageHandlers(state),
    ...createMockApi({ signedIn: true, settings }).handlers,
  );
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsPage projectId="p-canopy" tab={tab} />
    </QueryClientProvider>,
  );
  return state;
}

async function row(listName: string, name: string) {
  const list = await screen.findByRole("list", { name: listName });
  const label = await within(list).findByText(name, { selector: "label" });
  const item = label.closest("li");
  if (item === null) throw new Error(`no row for ${name}`);
  return within(item);
}

describe("installed rows (FR-24, FR-33)", () => {
  it("gives Uninstall only to canopy installs, badges local ones and names a skill's package", async () => {
    renderPage("project");
    const canopy = await row("Skills", "commit-style");
    expect(canopy.getByRole("button", { name: "Uninstall commit-style" })).toBeInTheDocument();
    expect(canopy.getByText("project")).toBeInTheDocument();
    expect(canopy.queryByText("Local")).toBeNull();

    const local = await row("Skills", "design");
    expect(local.getByText("Local")).toBeInTheDocument();
    expect(local.queryByRole("button", { name: /Uninstall/ })).toBeNull();

    const bundled = await row("Skills", "lint-rules");
    expect(bundled.getByText("npm:@acme/pi-lint-kit@1.4.0")).toBeInTheDocument();
    expect(bundled.queryByRole("button", { name: /Uninstall/ })).toBeNull();

    const pkg = await row("Extensions", "package:npm:pi-web-search@0.3.2");
    expect(pkg.getByText("global")).toBeInTheDocument();
    expect(pkg.getByRole("button", { name: "Uninstall npm:pi-web-search" })).toBeInTheDocument();
    const localExtension = await row("Extensions", "guard");
    expect(localExtension.getByText("Local")).toBeInTheDocument();
    expect(localExtension.queryByRole("button", { name: /Uninstall/ })).toBeNull();
  });

  it("puts Add in each section, installing into the tab's scope", async () => {
    renderPage("global");
    const skills = await screen.findByRole("region", { name: "Skills" });
    const add = within(skills).getByRole("button", { name: "Add" });
    expect(add).toHaveAttribute("data-kind", "skill");
    expect(add).toHaveAttribute("data-scope", "global");
    const extensions = screen.getByRole("region", { name: "Extensions" });
    expect(within(extensions).getByRole("button", { name: "Add" })).toHaveAttribute(
      "data-kind",
      "package",
    );
  });
});

describe("uninstall (FR-27, FR-28)", () => {
  it("confirms, uninstalls from the row's own scope and drops the row", async () => {
    const state = renderPage("project");
    const skill = await row("Skills", "frontend-design");
    await userEvent.click(skill.getByRole("button", { name: "Uninstall frontend-design" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/every project/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Uninstall" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(state.requests).toEqual([
      {
        route: "uninstall",
        body: {
          requestId: expect.any(String),
          ref: { kind: "skill", name: "frontend-design" },
          target: { scope: "global" },
        },
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByText("frontend-design", { selector: "label" })).toBeNull(),
    );
  });

  it("removes a package with its bundled skills and asks for a restart when its tools were loaded", async () => {
    const state = renderPage("project");
    const pkg = await row("Extensions", "package:npm:@acme/pi-lint-kit@1.4.0");
    await userEvent.click(pkg.getByRole("button", { name: "Uninstall npm:@acme/pi-lint-kit" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Uninstall" }),
    );
    await waitFor(() => expect(useRestartNeeded.getState().needed).toBe(true));
    expect(state.requests[0]?.body).toMatchObject({
      ref: { kind: "package", source: "npm:@acme/pi-lint-kit" },
      target: { scope: "project", projectId: "p-canopy" },
    });
    await waitFor(() => expect(screen.queryByText("lint-rules", { selector: "label" })).toBeNull());
  });

  it("shows the install output when uninstall fails, and keeps the dialog open", async () => {
    renderPage("project", (state) => state.failUninstall.add("project:skill:commit-style"));
    const skill = await row("Skills", "commit-style");
    await userEvent.click(skill.getByRole("button", { name: "Uninstall commit-style" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Uninstall" }));

    expect(await within(dialog).findByText("Could not remove commit-style.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Install output")).toHaveTextContent("npm ERR! errno -13");
    expect(screen.getByText("commit-style", { selector: "label" })).toBeInTheDocument();
  });
});
