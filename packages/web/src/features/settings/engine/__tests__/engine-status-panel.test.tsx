import { createMockApi, type MockApi } from "@/mocks/handlers";
import { mockEngineStatus } from "@/mocks/engine-mock";
import type { EngineStatus } from "@pi-canopy/shared/engine/engine-status";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { EngineStatusSection } from "../engine-status-panel";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderSection(engineStatus: EngineStatus = mockEngineStatus()): MockApi {
  const api = createMockApi({ signedIn: true, engineStatus });
  server = setupServer(...api.handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EngineStatusSection />
    </QueryClientProvider>,
  );
  return api;
}

const treeList = () => screen.getByRole("list", { name: "Left out of tree nodes" });

describe("EngineStatusSection", () => {
  it("shows the release, the cache fix and each host", async () => {
    renderSection();
    const hosts = await screen.findByRole("list", { name: "Hosts" });
    const [terminal, tree] = within(hosts).getAllByRole("listitem");
    expect(terminal).toHaveTextContent(/Terminal tabs.*2 sessions.*212 MB.*pi 1\.10\.0/);
    expect(tree).toHaveTextContent(/Tree nodes.*Draining.*1 session.*388 MB.*pi 1\.9\.4/);
    expect(screen.getByText("Installed")).toBeVisible();
    expect(screen.getByText(">=1.10.0 <1.11.0")).toBeVisible();
    expect(screen.getByText(/loader hook applies/)).toBeVisible();
  });

  it("says why it runs the bundled SDK and when the cache is not shared", async () => {
    renderSection({
      ...mockEngineStatus(),
      pi: {
        source: "bundled",
        version: "1.10.0",
        reason: "untested",
        note: "pi 1.11.0 is installed.",
      },
      cacheFix: "none",
      hosts: [],
    });
    expect(
      await screen.findByText(/outside the tested range\. pi 1\.11\.0 is installed\./),
    ).toBeVisible();
    expect(screen.getByText("Not shared")).toBeVisible();
    expect(screen.getByText(/None running/)).toBeVisible();
  });

  it("allows an extension, leaves one out with a reason, and restores the defaults", async () => {
    const api = renderSection();
    const user = userEvent.setup();
    await screen.findByRole("list", { name: "Hosts" });
    const defaults = mockEngineStatus().denyLists.tree;
    expect(within(treeList()).getAllByRole("listitem")).toHaveLength(defaults.length);

    await user.click(within(treeList()).getByRole("button", { name: "Allow subagents" }));
    await waitFor(() =>
      expect(api.state.engineStatus.denyLists.tree.map((entry) => entry.extension)).toEqual(
        defaults.map((entry) => entry.extension).filter((name) => name !== "subagents"),
      ),
    );

    const form = screen.getByRole("form", { name: "Leave an extension out of tree nodes" });
    await user.click(within(form).getByRole("button", { name: "Leave out" }));
    expect(within(form).getByText("Name the extension and say why.")).toBeVisible();
    await user.type(within(form).getByLabelText("Extension"), "pi-vim");
    await user.type(within(form).getByLabelText("Reason"), "again");
    await user.click(within(form).getByRole("button", { name: "Leave out" }));
    expect(within(form).getByText("pi-vim is already on the list.")).toBeVisible();

    await user.clear(within(form).getByLabelText("Extension"));
    await user.type(within(form).getByLabelText("Extension"), "my-ext");
    await user.click(within(form).getByRole("button", { name: "Leave out" }));
    await waitFor(() =>
      expect(api.state.engineStatus.denyLists.tree.at(-1)).toEqual({
        extension: "my-ext",
        reason: "again",
        origin: "user",
      }),
    );
    expect(within(form).getByLabelText("Extension")).toHaveValue("");
    expect(await within(treeList()).findByText("my-ext")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Restore defaults" }));
    await waitFor(() => expect(api.state.engineStatus.denyLists.tree).toEqual(defaults));
    expect(screen.queryByRole("button", { name: "Restore defaults" })).toBeNull();
  });
});
