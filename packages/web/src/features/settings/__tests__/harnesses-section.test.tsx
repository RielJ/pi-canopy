import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, expect, it } from "vitest";
import { HarnessesSection } from "../harnesses-section";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

it("shows why a harness did not load and how to fix it, then its health after a retry", async () => {
  const state = createSettingsMockState();
  const ready = state.harnesses;
  state.harnesses = [
    {
      state: "failed",
      harness: "pi",
      reason: "The pi settings did not load: no answer in 10 s",
      fixHint: "Try again, then restart canopy.",
    },
  ];
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HarnessesSection />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Did not load")).toBeInTheDocument();
  expect(screen.getByText("The pi settings did not load: no answer in 10 s")).toBeInTheDocument();
  expect(screen.getByText("Try again, then restart canopy.")).toBeInTheDocument();

  state.harnesses = ready;
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("Ready")).toBeInTheDocument();
  expect(screen.queryByText("Try again, then restart canopy.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
});
