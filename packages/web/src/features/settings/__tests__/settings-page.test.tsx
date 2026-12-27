import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsPage, type SettingsPageProps } from "../settings-page";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderPage(props: Partial<SettingsPageProps> = {}) {
  const state: SettingsMockState = createSettingsMockState();
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsPage projectId="p-ship" tab="project" {...props} />
    </QueryClientProvider>,
  );
  return { state };
}

function section(name: string) {
  return screen.getByRole("region", { name });
}

describe("SettingsPage", () => {
  it("edits and saves the project's General fields", async () => {
    const { state } = renderPage();
    const name = await screen.findByLabelText("Name");
    expect(name).toHaveValue("shop");
    await userEvent.clear(name);
    await userEvent.type(name, "Shop front");
    const limit = screen.getByLabelText("Build limit");
    await userEvent.type(limit, "1");
    await userEvent.click(within(section("General")).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")).toMatchObject({
        name: "Shop front",
        baseBranch: "develop",
        buildLimit: 1,
      }),
    );
  });

  it("lists the allowed run commands and removes one", async () => {
    const { state } = renderPage();
    const shop = state.projectSettings.get("p-ship");
    if (shop === undefined) throw new Error("no p-ship settings");
    const unit = ["pnpm", "--filter", "frontend", "test:unit"];
    state.projectSettings.set("p-ship", { ...shop, runCommands: [unit, ["pnpm", "lint"]] });
    const allowed = within(await screen.findByRole("region", { name: "Allowed commands" }));
    expect(await allowed.findByText("pnpm --filter frontend test:unit")).toBeInTheDocument();
    await userEvent.click(allowed.getByRole("button", { name: "Remove pnpm lint" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")).toMatchObject({
        name: "shop",
        runCommands: [unit],
      }),
    );
    await waitFor(() => expect(allowed.queryByText("pnpm lint")).not.toBeInTheDocument());
  });

  it("lists the allowed folders and removes one", async () => {
    const { state } = renderPage();
    const shop = state.projectSettings.get("p-ship");
    if (shop === undefined) throw new Error("no p-ship settings");
    state.projectSettings.set("p-ship", { ...shop, readFolders: ["/work/docs", "/work/api"] });
    const allowed = within(await screen.findByRole("region", { name: "Allowed folders" }));
    await userEvent.click(await allowed.findByRole("button", { name: "Remove /work/docs" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")?.readFolders).toEqual(["/work/api"]),
    );
  });

  it("adds a preview command and removes it", async () => {
    const { state } = renderPage();
    const previews = within(await screen.findByRole("region", { name: "Previews" }));
    expect(await previews.findByText("None yet.")).toBeInTheDocument();
    await userEvent.type(previews.getByLabelText("Preview name"), "web");
    // userEvent reads `{` as a key descriptor; `{{` types one brace.
    await userEvent.type(previews.getByLabelText("Preview command"), "pnpm dev --port {{port}");
    await userEvent.type(previews.getByLabelText("Preview folder (optional)"), "frontend");
    await userEvent.click(previews.getByRole("button", { name: "Add preview" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")).toMatchObject({
        name: "shop",
        previews: [{ name: "web", command: "pnpm dev --port {port}", cwd: "frontend" }],
      }),
    );
    expect(await previews.findByText("frontend$ pnpm dev --port {port}")).toBeInTheDocument();
    expect(previews.getByLabelText("Preview name")).toHaveValue("");
    await userEvent.click(previews.getByRole("button", { name: "Remove web" }));
    await waitFor(() => expect(state.projectSettings.get("p-ship")?.previews).toEqual([]));
  });

  it("refuses a second preview with the same name", async () => {
    const { state } = renderPage();
    const shop = state.projectSettings.get("p-ship");
    if (shop === undefined) throw new Error("no p-ship settings");
    state.projectSettings.set("p-ship", {
      ...shop,
      previews: [{ name: "dev", command: "pnpm dev" }],
    });
    const previews = within(await screen.findByRole("region", { name: "Previews" }));
    await previews.findByText("pnpm dev");
    await userEvent.type(previews.getByLabelText("Preview name"), "Dev");
    await userEvent.type(previews.getByLabelText("Preview command"), "pnpm start");
    await userEvent.click(previews.getByRole("button", { name: "Add preview" }));
    expect(await previews.findByText("A preview named Dev exists already")).toBeInTheDocument();
    expect(state.projectSettings.get("p-ship")?.previews).toEqual([
      { name: "dev", command: "pnpm dev" },
    ]);
  });

  it("edits what project setup saved, and keeps an unsaved General draft (PS-6)", async () => {
    const { state } = renderPage();
    const saved = () => state.projectSettings.get("p-ship");
    await userEvent.type(await screen.findByLabelText("Name"), " front");
    const checks = within(section("Check commands"));
    // Found in the repo but never saved: offered, not shown as the project's command.
    expect(await checks.findByLabelText("Test")).toHaveValue("");
    await userEvent.click(checks.getByRole("button", { name: /^Use just test/ }));
    await userEvent.click(checks.getByRole("button", { name: "Save check commands" }));
    await waitFor(() => expect(saved()?.checkCommands).toEqual({ test: "just test" }));

    const worktree = within(section("Worktree setup"));
    await userEvent.type(worktree.getByLabelText("Install command"), "bun install");
    await userEvent.click(worktree.getByRole("checkbox", { name: "packages/web/.env.local" }));
    await userEvent.click(worktree.getByRole("button", { name: "Save worktree setup" }));
    await waitFor(() =>
      expect(saved()?.worktreeSetup).toEqual({
        install: "bun install",
        copyFiles: ["packages/web/.env.local"],
      }),
    );
    expect(saved()).toMatchObject({ name: "shop", checkCommands: { test: "just test" } });
    expect(screen.getByLabelText("Name")).toHaveValue("shop front");
  });

  it("edits shared pi-check settings", async () => {
    const { state } = renderPage();
    const checks = within(await screen.findByRole("region", { name: "Check reuse" }));
    const reuse = await checks.findByRole("switch", { name: "Reuse matching passes" });
    expect(reuse).toBeChecked();
    await userEvent.click(reuse);
    await userEvent.type(checks.getByLabelText("Never reuse"), "playwright\nplaywright");
    await userEvent.type(checks.getByLabelText("Produced paths"), "dist/**");
    await userEvent.type(checks.getByLabelText("Key environment"), "CI");
    await userEvent.type(checks.getByLabelText("Extra key paths"), "fixtures/**");
    await userEvent.click(checks.getByRole("button", { name: "Save check settings" }));
    await waitFor(() =>
      expect(state.projectCheckConfigs.get("p-ship")).toEqual({
        reuse: false,
        neverReuse: ["playwright"],
        produces: ["dist/**"],
        keyEnv: ["CI"],
        extraKeyPaths: ["fixtures/**"],
      }),
    );
  });

  it("shows field errors and sends nothing for an invalid General draft", async () => {
    const { state } = renderPage();
    const branch = await screen.findByLabelText("Base branch");
    await userEvent.clear(branch);
    await userEvent.type(branch, "bad branch");
    await userEvent.click(within(section("General")).getByRole("button", { name: "Save" }));
    expect(await within(section("General")).findByRole("alert")).toBeInTheDocument();
    expect(state.projectSettings.get("p-ship")?.baseBranch).toBe("develop");
  });

  it("rejects invalid JSON in the project config editor", async () => {
    const { state } = renderPage({ section: "config" });
    const editor = await screen.findByLabelText("Project config JSON");
    await waitFor(() => expect(editor).toHaveFocus());
    fireEvent.change(editor, { target: { value: "{ name: " } });
    await userEvent.click(screen.getByRole("button", { name: "Save config" }));
    const errors = await screen.findByRole("alert", { name: "Config errors" });
    expect(errors).toHaveTextContent(/^Invalid JSON/);
    expect(state.projectSettings.get("p-ship")?.name).toBe("shop");
  });

  it("lists schema errors with their field paths", async () => {
    const { state } = renderPage();
    const editor = await screen.findByLabelText("Project config JSON");
    fireEvent.change(editor, {
      target: {
        value: JSON.stringify({
          harness: "pi",
          name: "shop",
          baseBranch: "develop",
          buildLimit: 0,
          skills: { tdd: "yes" },
        }),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save config" }));
    const errors = await screen.findByRole("alert", { name: "Config errors" });
    expect(errors).toHaveTextContent("buildLimit:");
    expect(errors).toHaveTextContent("skills.tdd:");
    expect(state.projectSettings.get("p-ship")).not.toHaveProperty("buildLimit");
  });

  it("saves valid JSON from the project config editor", async () => {
    const { state } = renderPage();
    const editor = await screen.findByLabelText("Project config JSON");
    fireEvent.change(editor, {
      target: {
        value: JSON.stringify({
          harness: "pi",
          name: "Shop",
          baseBranch: "develop",
          driverWaveCap: 3,
        }),
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save config" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")).toMatchObject({
        name: "Shop",
        driverWaveCap: 3,
      }),
    );
    // The General form shows what the server saved.
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Shop"));
  });

  it("shows the server's refusal of a config", async () => {
    renderPage();
    const editor = await screen.findByLabelText("Project config JSON");
    fireEvent.change(editor, {
      target: { value: JSON.stringify({ harness: "pi", name: "shop", baseBranch: "nope" }) },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save config" }));
    expect(await screen.findByText("Branch nope does not exist.")).toBeInTheDocument();
  });

  it("edits and saves the Global tab", async () => {
    const { state } = renderPage({ tab: "global" });
    const cap = await screen.findByLabelText("Default build limit");
    expect(cap).toHaveValue("6");
    await userEvent.clear(cap);
    await userEvent.type(cap, "4");
    await userEvent.type(screen.getByLabelText("Browse roots"), "/Users/dev/code");
    await userEvent.click(within(section("General")).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.global).toMatchObject({ buildCap: 4, browseRoots: ["/Users/dev/code"] }),
    );
  });

  it("rejects a relative browse root on the Global tab", async () => {
    const { state } = renderPage({ tab: "global" });
    await userEvent.type(await screen.findByLabelText("Browse roots"), "code");
    await userEvent.click(within(section("General")).getByRole("button", { name: "Save" }));
    expect(
      await within(section("General")).findByText(/Line 1: use an absolute path/),
    ).toBeInTheDocument();
    expect(state.global.browseRoots).toBeUndefined();
  });

  it("validates the global config editor with the global schema", async () => {
    renderPage({ tab: "global" });
    const editor = await screen.findByLabelText("Global config JSON");
    fireEvent.change(editor, { target: { value: JSON.stringify({ harness: "pi", buildCap: 0 }) } });
    await userEvent.click(screen.getByRole("button", { name: "Save config" }));
    expect(await screen.findByRole("alert", { name: "Config errors" })).toHaveTextContent(
      "buildCap:",
    );
  });
});
