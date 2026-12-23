import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AddProjectDialog } from "../add-project-dialog";

let server: SetupServer | undefined;
// cmdk measures its list; jsdom has no ResizeObserver.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderDialog() {
  const state: SettingsMockState = createSettingsMockState();
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  const onAdded = vi.fn<(projectId: string) => void>();
  const onOpenChange = vi.fn<(open: boolean) => void>();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddProjectDialog open onOpenChange={onOpenChange} onAdded={onAdded} />
    </QueryClientProvider>,
  );
  return { state, onAdded, onOpenChange };
}

async function typePath(text: string) {
  const dialog = await screen.findByRole("dialog", { name: "Add project" });
  const input = within(dialog).getByRole("combobox", { name: "Folder path" });
  await userEvent.clear(input);
  await userEvent.type(input, text);
  return dialog;
}

describe("AddProjectDialog", () => {
  it("starts at the browse roots", async () => {
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "Add project" });
    expect(await within(dialog).findByRole("option", { name: "dev" })).toBeInTheDocument();
  });

  it("autocompletes the typed path and marks git repos", async () => {
    renderDialog();
    const dialog = await typePath("/Users/dev/code/");
    const blog = await within(dialog).findByRole("option", { name: /blog/ });
    expect(within(blog).getByText("git")).toBeInTheDocument();
    const notes = within(dialog).getByRole("option", { name: "notes" });
    expect(within(notes).queryByText("git")).toBeNull();

    await userEvent.type(within(dialog).getByRole("combobox", { name: "Folder path" }), "bl");
    await waitFor(() => expect(within(dialog).queryByRole("option", { name: "notes" })).toBeNull());
    expect(within(dialog).getByRole("option", { name: /blog/ })).toBeInTheDocument();
  });

  it("finds a repo in any folder by a few letters of its name", async () => {
    renderDialog();
    const dialog = await typePath("acdash");
    const found = await within(dialog).findByRole("option", { name: /acme-dashboard/ });
    expect(found).toHaveTextContent("code/clients");
    await userEvent.click(found);
    expect(within(dialog).getByRole("combobox", { name: "Folder path" })).toHaveValue(
      "/Users/dev/code/clients/acme-dashboard/",
    );
    expect(await within(dialog).findByText("Git repository.")).toBeInTheDocument();
  });

  it("opens a folder when it is picked", async () => {
    renderDialog();
    const dialog = await typePath("/Users/dev/code/");
    await userEvent.click(await within(dialog).findByRole("option", { name: "clients" }));
    expect(within(dialog).getByRole("combobox", { name: "Folder path" })).toHaveValue(
      "/Users/dev/code/clients/",
    );
    expect(
      await within(dialog).findByRole("option", { name: /acme-dashboard/ }),
    ).toBeInTheDocument();
  });

  it("adds a repo, closes and hands it over", async () => {
    const { state, onAdded, onOpenChange } = renderDialog();
    const dialog = await typePath("/Users/dev/code/blog");
    await within(dialog).findByText("Git repository.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const project = state.projects.find((p) => p.path === "/Users/dev/code/blog");
    expect(onAdded).toHaveBeenCalledWith(project?.id);
    expect(project).toMatchObject({ name: "blog", baseBranch: "main" });
  });

  it("runs git init in an empty folder, then adds it", async () => {
    const { state, onAdded } = renderDialog();
    const dialog = await typePath("/Users/dev/code/empty-idea");
    await userEvent.click(await within(dialog).findByRole("button", { name: "git init and add" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(state.folders.get("/Users/dev/code/empty-idea")?.isGit).toBe(true);
    expect(state.projects.some((p) => p.path === "/Users/dev/code/empty-idea")).toBe(true);
  });

  it("offers to create a missing folder", async () => {
    const { state, onAdded } = renderDialog();
    const dialog = await typePath("/Users/dev/code/brand-new");
    await userEvent.click(
      await within(dialog).findByRole("button", { name: "Create, git init and add" }),
    );
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(state.folders.get("/Users/dev/code/brand-new")?.isGit).toBe(true);
  });

  it("won't add a plain folder", async () => {
    renderDialog();
    const dialog = await typePath("/Users/dev/code/notes");
    expect(
      await within(dialog).findByText("Not a git repository. Pick a repository inside it."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Add project" })).toBeDisabled();
  });

  it("shows the server's refusal", async () => {
    const { onAdded } = renderDialog();
    const dialog = await typePath("/Users/dev/code/pi-canopy");
    await within(dialog).findByText("Git repository.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "/Users/dev/code/pi-canopy is already the project pi-canopy.",
    );
    expect(onAdded).not.toHaveBeenCalled();
  });
});
