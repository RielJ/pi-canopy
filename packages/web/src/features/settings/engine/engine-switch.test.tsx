import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { EngineSwitchSection } from "./engine-switch";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderSection() {
  const state = createSettingsMockState();
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EngineSwitchSection projectId="p-ship" />
    </QueryClientProvider>,
  );
  return { state };
}

describe("EngineSwitchSection", () => {
  it("shows Durable by default and saves pi for new trees", async () => {
    const { state } = renderSection();
    const durable = await screen.findByRole("radio", { name: "Durable" });
    await waitFor(() => expect(durable).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByText(/Pi Durable runs each node/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("radio", { name: "pi" }));
    await waitFor(() => expect(state.projectEngines.get("p-ship")).toBe("pi"));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "pi" })).toHaveAttribute("aria-checked", "true"),
    );
    expect(screen.getByText(/Each node is a pi session/)).toBeInTheDocument();
  });

  it("keeps the engine when the picked one is clicked again", async () => {
    const { state } = renderSection();
    const durable = await screen.findByRole("radio", { name: "Durable" });
    await waitFor(() => expect(durable).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(durable);
    expect(durable).toHaveAttribute("aria-checked", "true");
    expect(state.projectEngines.size).toBe(0);
  });
});
