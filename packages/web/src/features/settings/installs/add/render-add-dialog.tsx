import { createMockApi } from "@/mocks/handlers";
import {
  createInstallsAddMockState,
  installsAddHandlers,
  type InstallsAddMockState,
} from "@/mocks/installs-add-mock";
import type { InstallKind, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { AddInstallButton } from "./add-install-button";

/** Test helper: the Add button against the install mock. Call `close` in `afterEach`. */
export function renderAddDialog(
  kind: InstallKind,
  target: InstallTarget = { scope: "project", projectId: "p1" },
): { state: InstallsAddMockState; server: SetupServer; queryClient: QueryClient } {
  const state = createInstallsAddMockState({ now: 0 });
  const server = setupServer(
    ...installsAddHandlers(state),
    ...createMockApi({ signedIn: true }).handlers,
  );
  server.listen({ onUnhandledFrame: "error" });
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <AddInstallButton kind={kind} target={target} />
    </QueryClientProvider>,
  );
  return { state, server, queryClient };
}

/** Opens the dialog from Add and returns it. */
export async function openAddDialog(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  return screen.findByRole("dialog");
}

/** Types `source` into the search field, submits it, and waits for the preview. */
export async function previewSource(dialog: HTMLElement, source: string): Promise<void> {
  await userEvent.type(within(dialog).getByRole("searchbox"), `${source}{Enter}`);
  await within(dialog).findByRole("button", { name: /^Install/ });
}
