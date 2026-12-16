import { createMockApi } from "@/mocks/handlers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { GateLine, gateLineText } from "../gate-line";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

describe("gateLineText", () => {
  it("says passed, or names the failed command (U1)", () => {
    expect(gateLineText({ result: "pass" })).toBe("Checks passed");
    expect(
      gateLineText({
        result: "pass",
        reused: [{ command: "test", at: 1, logPath: "/tmp/test.log", durationMs: 2_000 }],
      }),
    ).toBe("Checks passed · 1 reused");
    expect(gateLineText({ result: "fail", failed: "test" })).toBe("Checks failed: test");
    expect(gateLineText({ result: "fail" })).toBe("Checks failed: review");
    expect(gateLineText({ result: "env", failed: "lint" })).toBe("Checks could not run: lint");
    expect(gateLineText({ result: "none" })).toBe("No checks to run");
  });
});

function renderLine(gate: Parameters<typeof GateLine>[0]["gate"]) {
  const mock = createMockApi({ signedIn: true });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GateLine threadId="t-1" gate={gate} />
    </QueryClientProvider>,
  );
}

describe("GateLine", () => {
  it("shows a pass as plain text, with nothing to open", () => {
    renderLine({ result: "pass" });
    expect(screen.getByText("Checks passed").tagName).toBe("P");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows reused attribution and reruns through the force endpoint", async () => {
    renderLine({
      result: "pass",
      reused: [
        {
          command: "pnpm test",
          at: 1,
          callerRef: "node:16846",
          logPath: "/logs/original.log",
          durationMs: 252_000,
        },
      ],
    });
    await userEvent.click(screen.getByRole("button", { name: "Checks passed · 1 reused" }));
    expect(screen.getByText("node:16846 · 4m")).toBeInTheDocument();
    expect(screen.getByText("/logs/original.log")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Rerun fresh" }));
    expect(await screen.findByText("Checks passed")).toBeInTheDocument();
  });

  it("opens the failed command's log from the line", async () => {
    renderLine({ result: "fail", failed: "test" });
    await userEvent.click(screen.getByRole("button", { name: "Checks failed: test" }));
    expect(await screen.findByRole("dialog", { name: "Check log" })).toBeInTheDocument();
    expect(await screen.findByText(/expected 2, got 3/)).toBeInTheDocument();
    expect(screen.getByText("· exit 1", { exact: false })).toBeInTheDocument();
  });
});
