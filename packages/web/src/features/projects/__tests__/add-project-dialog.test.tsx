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

  it("adds a repo, then saves the setup step", async () => {
    const { state, onAdded } = renderDialog();
    const dialog = await typePath("/Users/dev/code/blog");
    await within(dialog).findByText("Git repository.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add project" }));

    const setup = await screen.findByRole("dialog", { name: "Set up blog" });
    const name = await within(setup).findByLabelText("Name");
    expect(name).toHaveValue("blog");
    expect(within(setup).getByLabelText("Base branch")).toHaveValue("main");
    expect(within(setup).getByText("Configure later in Settings.")).toBeInTheDocument();
    await userEvent.clear(name);
    await userEvent.type(name, "Blog");
    await userEvent.type(within(setup).getByLabelText("Build limit"), "1");
    await userEvent.click(within(setup).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    const project = state.projects.find((p) => p.path === "/Users/dev/code/blog");
    expect(onAdded).toHaveBeenCalledWith(project?.id);
    expect(project?.name).toBe("Blog");
    expect(state.projectSettings.get(project?.id ?? "")?.buildLimit).toBe(1);
  });

  it("saves a build limit above the global default: there is no hard cap", async () => {
    const { onAdded, state } = renderDialog();
    const dialog = await typePath("/Users/dev/code/blog");
    await within(dialog).findByText("Git repository.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
    const setup = await screen.findByRole("dialog", { name: "Set up blog" });
    await userEvent.type(await within(setup).findByLabelText("Build limit"), "9");
    await userEvent.click(within(setup).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    const project = state.projects.find((p) => p.path === "/Users/dev/code/blog");
    expect(state.projectSettings.get(project?.id ?? "")?.buildLimit).toBe(9);
  });

  it("runs git init in an empty folder, then adds it", async () => {
    const { state } = renderDialog();
    const dialog = await typePath("/Users/dev/code/empty-idea");
    await userEvent.click(await within(dialog).findByRole("button", { name: "git init and add" }));
    await screen.findByRole("dialog", { name: "Set up empty-idea" });
    expect(state.folders.get("/Users/dev/code/empty-idea")?.isGit).toBe(true);
    expect(state.projects.some((p) => p.path === "/Users/dev/code/empty-idea")).toBe(true);
  });

  it("offers to create a missing folder", async () => {
    const { state } = renderDialog();
    const dialog = await typePath("/Users/dev/code/brand-new");
    await userEvent.click(
      await within(dialog).findByRole("button", { name: "Create, git init and add" }),
    );
    await screen.findByRole("dialog", { name: "Set up brand-new" });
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
