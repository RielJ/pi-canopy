import { createMockApi } from "@/mocks/handlers";
import {
  createSettingsMockState,
  settingsHandlers,
  type SettingsMockState,
} from "@/mocks/settings-mock";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DangerZone, nextProjectAfterRemove } from "./danger-zone";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderZone(projectId: string, edit?: (state: SettingsMockState) => void) {
  const state = createSettingsMockState();
  edit?.(state);
  server = setupServer(...settingsHandlers(state), ...createMockApi({ signedIn: true }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  const onRemoved = vi.fn<(next: string | null) => void>();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DangerZone projectId={projectId} onRemoved={onRemoved} />
    </QueryClientProvider>,
  );
  return { state, onRemoved };
}

async function openRemove() {
  await userEvent.click(screen.getByRole("button", { name: "Remove project" }));
  return screen.findByRole("alertdialog");
}

function view(id: string, lastUsedAt: number, removedAt?: number): ProjectView {
  return {
    id,
    path: `/code/${id}`,
    name: id,
    baseBranch: "main",
    createdAt: 0,
    lastUsedAt,
    ...(removedAt === undefined ? {} : { removedAt }),
    branch: "main",
    shortSha: "abc1234",
    needsYou: 0,
    pathMissing: false,
  };
}

describe("nextProjectAfterRemove", () => {
  it("picks the most recently used other live project", () => {
    const projects = [view("a", 3), view("b", 2), view("c", 9, 1), view("d", 5)];
    expect(nextProjectAfterRemove(projects, "a")).toBe("d");
  });

  it("returns null when no other project is left", () => {
    expect(nextProjectAfterRemove([view("a", 1), view("b", 2, 1)], "a")).toBeNull();
  });
});

describe("DangerZone", () => {
  it("removes an idle project after confirming and names the next project", async () => {
    const { state, onRemoved } = renderZone("proj-shop");
    const dialog = await openRemove();
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Remove shop?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith("proj-canopy"));
    expect(state.projects.find((project) => project.id === "proj-shop")?.removedAt).toBeTypeOf(
      "number",
    );
  });

  it("does nothing when the confirmation is cancelled", async () => {
    const { state, onRemoved } = renderZone("proj-shop");
    const dialog = await openRemove();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(onRemoved).not.toHaveBeenCalled();
    expect(state.projects.find((project) => project.id === "proj-shop")?.removedAt).toBeUndefined();
  });

  it("lists the live threads of a busy project, stops them, then removes", async () => {
    const { state, onRemoved } = renderZone("proj-canopy");
    const dialog = await openRemove();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    const live = await within(dialog).findByRole("list", { name: "Live threads" });
    expect(within(live).getAllByRole("listitem")).toHaveLength(2);
    expect(live).toHaveTextContent("Add rate limiting to sync");
    expect(live).toHaveTextContent("Queued");
    expect(onRemoved).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Stop all" }));
    await waitFor(() =>
      expect(within(dialog).queryByRole("list", { name: "Live threads" })).not.toBeInTheDocument(),
    );
    expect(state.liveThreads.has("proj-canopy")).toBe(false);

    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith("proj-shop"));
  });

  it("reports null when the last project is removed", async () => {
    const { onRemoved } = renderZone("proj-shop", (state) => {
      state.projects = state.projects.filter((project) => project.id === "proj-shop");
    });
    const dialog = await openRemove();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith(null));
  });
});
