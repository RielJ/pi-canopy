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
import { SettingsPage } from "../../settings-page";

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

/** A skill row, found through its Off | Manual | Auto radio group, which the skill's name labels. */
async function skillRow(name: string) {
  const list = await screen.findByRole("list", { name: "Skills" });
  const item = (await within(list).findByRole("radiogroup", { name })).closest("li");
  if (item === null) throw new Error(`no row for ${name}`);
  return within(item);
}

/** Opens a skill's details sheet from its Preview button: Uninstall and the facts live there. */
async function openSkill(name: string) {
  const row = await skillRow(name);
  await userEvent.click(row.getByRole("button", { name: `Preview ${name}` }));
  return within(await screen.findByRole("dialog"));
}

async function closeSheet() {
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("installed rows (FR-24, FR-33)", () => {
  it("gives Uninstall only to canopy installs, badges local ones and names a skill's package", async () => {
    renderPage("project");
    // The row keeps only the scope chip; the rest is in the sheet.
    expect((await skillRow("commit-style")).getByText("Local")).toBeInTheDocument();
    expect((await skillRow("design")).getByText("Global")).toBeInTheDocument();

    const canopy = await openSkill("commit-style");
    expect(canopy.getByRole("button", { name: "Uninstall commit-style" })).toBeInTheDocument();
    expect(canopy.getByText("By pi-canopy")).toBeInTheDocument();
    await closeSheet();

    const local = await openSkill("design");
    expect(local.getByText("By hand")).toBeInTheDocument();
    expect(local.queryByRole("button", { name: /Uninstall/ })).toBeNull();
    await closeSheet();

    const bundled = await openSkill("lint-rules");
    expect(bundled.getByText("npm:@acme/pi-lint-kit@1.4.0")).toBeInTheDocument();
    expect(bundled.queryByRole("button", { name: /Uninstall/ })).toBeNull();
    await closeSheet();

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
    const skill = await openSkill("frontend-design");
    const rowButton = skill.getByRole("button", { name: "Uninstall frontend-design" });
    // The row action is quiet; only the confirm button in the dialog is the destructive one.
    expect(rowButton).toHaveAttribute("data-variant", "outline");
    await userEvent.click(rowButton);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/every project/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Uninstall" });
    expect(confirm).toHaveAttribute("data-variant", "destructive");
    await userEvent.click(confirm);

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
      expect(screen.queryByRole("radiogroup", { name: "frontend-design" })).toBeNull(),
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
    await waitFor(() =>
      expect(screen.queryByRole("radiogroup", { name: "lint-rules" })).toBeNull(),
    );
  });

  it("shows the install output when uninstall fails, and keeps the dialog open", async () => {
    renderPage("project", (state) => state.failUninstall.add("project:skill:commit-style"));
    const skill = await openSkill("commit-style");
    await userEvent.click(skill.getByRole("button", { name: "Uninstall commit-style" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Uninstall" }));

    expect(await within(dialog).findByText("Could not remove commit-style.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Install output")).toHaveTextContent("npm ERR! errno -13");
    // The row stays, behind the still-open sheet (which hides it from the accessibility tree).
    expect(
      screen.getByRole("radiogroup", { name: "commit-style", hidden: true }),
    ).toBeInTheDocument();
  });
});

describe("updates (FR-25, FR-26)", () => {
  it("checks only when asked, in every scope the section lists", async () => {
    const state = renderPage("project");
    const skills = await screen.findByRole("region", { name: "Skills" });
    await skillRow("commit-style");
    expect(state.requests).toEqual([]);
    expect(within(skills).queryByRole("button", { name: /^Update/ })).toBeNull();

    await userEvent.click(within(skills).getByRole("button", { name: "Check for updates" }));
    expect(await within(skills).findByText("1 update available.")).toBeInTheDocument();
    expect(state.requests.map(({ body }) => body)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "skill",
          target: { scope: "project", projectId: "p-canopy" },
        }),
        expect.objectContaining({ kind: "skill", target: { scope: "global" } }),
      ]),
    );
    const canopy = await skillRow("commit-style");
    expect(
      canopy.getByRole("button", { name: "Update commit-style to a1b2c3d" }),
    ).toBeInTheDocument();
    const other = await skillRow("frontend-design");
    expect(other.queryByRole("button", { name: /^Update/ })).toBeNull();
  });

  it("lists the checks that failed", async () => {
    renderPage("project", (state) =>
      state.failCheck.set("global:skill:frontend-design", "Repository not found."),
    );
    const skills = await screen.findByRole("region", { name: "Skills" });
    await skillRow("commit-style");
    await userEvent.click(within(skills).getByRole("button", { name: "Check for updates" }));
    const failed = await within(skills).findByRole("list", { name: "Checks that failed" });
    expect(failed).toHaveTextContent("frontend-design: Repository not found.");
  });

  it("shows the SKILL.md diff and applies the staged update", async () => {
    const state = renderPage("project");
    const skills = await screen.findByRole("region", { name: "Skills" });
    await skillRow("commit-style");
    await userEvent.click(within(skills).getByRole("button", { name: "Check for updates" }));
    await userEvent.click(
      await within(skills).findByRole("button", { name: "Update commit-style to a1b2c3d" }),
    );
    const dialog = await screen.findByRole("dialog");
    const diff = await within(dialog).findByLabelText("Changes");
    expect(within(diff).getByText("+Add a `Slice:` trailer.")).toHaveAttribute(
      "data-change",
      "add",
    );
    expect(within(dialog).queryByLabelText("Run install scripts")).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Update" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state.requests.find(({ route }) => route === "applyInstallUpdate")?.body).toEqual({
      requestId: expect.any(String),
      previewId: "preview-1",
      scriptsAllowed: false,
      globalConfirmed: false,
    });
    expect(state.available.has("project:skill:commit-style")).toBe(false);
  });

  it("needs the global confirmation and passes the scripts choice for a global package", async () => {
    const state = renderPage("project");
    const extensions = await screen.findByRole("region", { name: "Extensions" });
    await row("Extensions", "package:npm:pi-web-search@0.3.2");
    await userEvent.click(within(extensions).getByRole("button", { name: "Check for updates" }));
    await userEvent.click(
      await within(extensions).findByRole("button", { name: "Update npm:pi-web-search to 0.4.0" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByLabelText("Changes");
    const update = within(dialog).getByRole("button", { name: "Update" });
    expect(update).toBeDisabled();
    await userEvent.click(within(dialog).getByLabelText("Run install scripts"));
    await userEvent.click(within(dialog).getByLabelText("Update it for every project"));
    await userEvent.click(update);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state.requests.find(({ route }) => route === "applyInstallUpdate")?.body).toMatchObject({
      scriptsAllowed: true,
      globalConfirmed: true,
    });
    expect(useRestartNeeded.getState().needed).toBe(true);
    expect(
      await screen.findByText("package:npm:pi-web-search@0.4.0", { selector: "label" }),
    ).toBeInTheDocument();
  });
});
