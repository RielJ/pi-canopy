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
import { RestartBanner } from "../restart-banner";
import { useRestartNeeded } from "../restart-store";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  useRestartNeeded.setState({ needed: false });
});

function renderBanner({
  managed = true,
  edit,
}: { managed?: boolean; edit?: (state: InstallsManageMockState) => void } = {}) {
  const settings = createSettingsMockState();
  if (managed) addManagedFixtures(settings);
  const state = createInstallsManageMockState(settings);
  edit?.(state);
  server = setupServer(
    ...installsManageHandlers(state),
    ...createMockApi({ signedIn: true, settings }).handlers,
  );
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RestartBanner projectId="p-canopy" />
    </QueryClientProvider>,
  );
  return state;
}

describe("restart banner (W7, FR-29)", () => {
  it("shows nothing when no tools wait for a restart", async () => {
    renderBanner({ managed: false });
    // Let the extensions list load first.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Restart to load new tools")).toBeNull();
  });

  it("shows when an uninstall or update said so, with no row asking", async () => {
    useRestartNeeded.setState({ needed: true });
    renderBanner({ managed: false });
    expect(await screen.findByText("Restart to load new tools")).toBeInTheDocument();
  });

  it("lists the running threads, restarts, waits for the server and hides the banner", async () => {
    const state = renderBanner();
    await userEvent.click(await screen.findByRole("button", { name: "Restart" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      await within(dialog).findByText("2 runs will pause and resume after the restart."),
    ).toBeInTheDocument();
    const threads = within(dialog).getByRole("list", { name: "Running threads" });
    expect(
      within(threads)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Port the recall tool", "Write the layout bench"]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Restart" }));
    expect(await within(dialog).findByText(/Restarting… This page reconnects/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull(), { timeout: 5_000 });
    expect(state.restart.restarts).toBe(1);
    expect(state.restart.downProbes).toBe(0);
    await waitFor(() => expect(screen.queryByText("Restart to load new tools")).toBeNull());
  });

  it("says to restart by hand, with no Restart button, when no recipe relaunches the server", async () => {
    const state = renderBanner({
      edit: (mock) => {
        mock.restart.supervised = false;
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Restart" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText(/start it again in its terminal/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Restart" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(state.requests).toEqual([]);
  });
});
