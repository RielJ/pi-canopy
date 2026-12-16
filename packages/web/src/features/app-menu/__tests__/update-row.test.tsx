import { errorMessage } from "@/lib/api/errors";
import { createMockApi } from "@/mocks/handlers";
import type { UpdateStatus } from "@pi-canopy/shared/contract/devices/server-update";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useReloadOnSwap, useStartUpdate, useUpdateStatus } from "../update-queries";
import { UpdateRow, type UpdateRowProps } from "../update-row";

const RUNNING = "79027907c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6";
const MAIN = {
  sha: "0f3131e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1",
  subject: "feat(web): outside-read approval card",
  committedAt: "2026-11-25T03:00:00Z",
};
const base = { available: true, running: RUNNING, latest: MAIN, behind: 3 } as const;
const job = { target: MAIN.sha, startedAt: "2026-11-25T04:00:00Z" };
const STARTED_AT = Date.parse(job.startedAt);

function renderRow(status: UpdateStatus | undefined, props: Partial<UpdateRowProps> = {}) {
  const onUpdate = vi.fn<() => void>();
  const onReload = vi.fn<() => void>();
  render(
    <UpdateRow
      status={status}
      now={STARTED_AT + 65_000}
      starting={false}
      startError={undefined}
      onUpdate={onUpdate}
      onReload={onReload}
      {...props}
    />,
  );
  return { onUpdate, onReload };
}

describe("UpdateRow", () => {
  it("is a plain Reload when updates are not available or the status has not answered", async () => {
    const { onReload } = renderRow({ available: false, reason: "Not a production release." });
    await userEvent.click(screen.getByRole("button", { name: /Reload/ }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Update to/)).toBeNull();
  });

  it("says Up to date and reloads when main is what runs", async () => {
    const { onReload, onUpdate } = renderRow({ ...base, state: "idle", behind: 0 });
    expect(screen.getByText("Up to date · Reload")).toBeTruthy();
    expect(screen.getByText("Running 7902790")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Up to date/ }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("offers main's short sha with the commit count and subject when behind", async () => {
    const { onUpdate } = renderRow({ ...base, state: "idle" });
    expect(screen.getByText("Update to 0f3131e")).toBeTruthy();
    expect(screen.getByText("3 new commits · feat(web): outside-read approval card")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Update to 0f3131e/ }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows building with the elapsed time and no button", () => {
    renderRow({ ...base, state: "building", ...job });
    expect(screen.getByText("Building 0f3131e…")).toBeTruthy();
    expect(screen.getByText("1 min 5 s")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows restarting with no button", () => {
    renderRow({ ...base, state: "restarting", ...job });
    expect(screen.getByText("Restarting…")).toBeTruthy();
    expect(screen.getByText("Waits for running tool calls")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a failure, its log on demand, and Try again", async () => {
    const { onUpdate } = renderRow({ ...base, state: "failed", ...job, error: "tsc: 2 errors" });
    expect(screen.getByText("Update failed")).toBeTruthy();
    expect(screen.queryByText("tsc: 2 errors")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Update failed/ }));
    expect(screen.getByLabelText("Build log").textContent).toBe("tsc: 2 errors");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows why the POST failed", () => {
    renderRow({ ...base, state: "idle" }, { startError: "An update is already running." });
    expect(screen.getByRole("alert").textContent).toBe("An update is already running.");
  });
});

/** The update wiring of `AppMenu`, without the router and the sync socket. */
function Harness({ reload }: { reload: () => void }) {
  const update = useUpdateStatus({ open: true });
  const start = useStartUpdate();
  useReloadOnSwap(update.data, reload);
  return (
    <UpdateRow
      status={update.data}
      now={update.dataUpdatedAt}
      starting={start.isPending}
      startError={start.isError ? errorMessage(start.error) : undefined}
      onUpdate={() => start.mutate("req-update-1")}
      onReload={reload}
    />
  );
}

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

describe("the update row against the mock server", () => {
  it("posts the update, follows building and restarting, then reloads on the new sha", async () => {
    const mock = createMockApi({ signedIn: true, update: { stepMs: 300 } });
    server = setupServer(...mock.handlers);
    server.listen({ onUnhandledFrame: "error" });
    const reload = vi.fn<() => void>();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness reload={reload} />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Update to 0f3131e/ }));
    expect(mock.state.update.requests).toEqual(["req-update-1"]);
    expect(await screen.findByText("Building 0f3131e…")).toBeTruthy();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    expect(screen.getByText("Up to date · Reload")).toBeTruthy();
  });
});
