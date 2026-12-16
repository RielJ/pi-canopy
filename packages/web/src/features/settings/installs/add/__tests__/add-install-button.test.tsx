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
import { afterEach, describe, expect, it } from "vitest";
import { AddInstallButton } from "../add-install-button";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const PROJECT: InstallTarget = { scope: "project", projectId: "p1" };

function renderAdd(kind: InstallKind, target: InstallTarget = PROJECT) {
  const state: InstallsAddMockState = createInstallsAddMockState({ now: 0 });
  server = setupServer(
    ...installsAddHandlers(state),
    ...createMockApi({ signedIn: true }).handlers,
  );
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddInstallButton kind={kind} target={target} />
    </QueryClientProvider>,
  );
  return state;
}

async function openDialog() {
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  return screen.findByRole("dialog");
}

describe("AddInstallButton: search and paste (W1, W2, FR-6, FR-7)", () => {
  it("searches skills.sh after typing pauses and previews a picked result", async () => {
    renderAdd("skill");
    const dialog = await openDialog();
    const field = within(dialog).getByRole("searchbox");
    expect(field).toHaveFocus();
    await userEvent.type(field, "release");
    const results = await within(dialog).findByRole("list", { name: "Search results" });
    await userEvent.click(within(results).getByRole("button", { name: /release-notes/ }));
    expect(await within(dialog).findByText("acme/agent-skills/release-notes")).toBeVisible();
  });

  it("asks for two characters before a skill search", async () => {
    renderAdd("skill");
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByRole("searchbox"), "r");
    expect(within(dialog).getByText("Type at least 2 characters to search.")).toBeVisible();
  });

  it("lists the most downloaded packages before any typing", async () => {
    renderAdd("package");
    const dialog = await openDialog();
    const results = await within(dialog).findByRole("list", { name: "Search results" });
    expect(within(results).getByRole("button", { name: /pi-hello/ })).toBeVisible();
  });

  it("shows a catalog outage inline and still accepts a pasted source", async () => {
    renderAdd("skill");
    const dialog = await openDialog();
    const field = within(dialog).getByRole("searchbox");
    await userEvent.type(field, "down");
    expect(await within(dialog).findByText("Search is unavailable")).toBeVisible();
    await userEvent.clear(field);
    await userEvent.type(field, "acme/agent-skills{Enter}");
    expect(await within(dialog).findByText("acme/agent-skills")).toBeVisible();
  });

  it("offers Preview for a pasted npm source", async () => {
    renderAdd("package");
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByRole("searchbox"), "npm:pi-hello@1.4.2");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Preview npm:pi-hello@1.4.2" }),
    );
    expect(await within(dialog).findByText("npm:pi-hello@1.4.2")).toBeVisible();
  });

  it("returns to search with the refusal when the source is not found", async () => {
    renderAdd("skill");
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByRole("searchbox"), "acme/missing{Enter}");
    expect(await within(dialog).findByText("acme/missing was not found.")).toBeVisible();
    expect(within(dialog).getByRole("searchbox")).toHaveValue("acme/missing");
  });

  it("returns focus to Add on close", async () => {
    renderAdd("skill");
    await openDialog();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();
  });
});
