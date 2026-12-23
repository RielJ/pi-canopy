/** First-time project setup (pi-kit PS-1) on the mock server, from its route. */
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import type { SetupStepStatus } from "@pi-canopy/shared/project-setup/project-setup";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

const ID = "p-canopy";

let stop: (() => void) | undefined;
afterEach(() => {
  cleanup();
  stop?.();
  localStorage.clear();
});

function openSetup({
  steps = {},
  settings = createSettingsMockState(),
}: {
  steps?: Record<string, SetupStepStatus>;
  settings?: SettingsMockState;
} = {}) {
  settings.projectSetups.set(ID, { phase: "setup", steps });
  const app = renderApp({ path: `/p/${ID}/setup`, api: { signedIn: true, settings } });
  stop = () => app.server.close();
  return { ...app, settings, saved: () => settings.projectSettings.get(ID) };
}

const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

const PI_DONE = { harness: "done", "pi:skills": "done", "pi:extensions": "done" } as const;

describe("project setup", () => {
  it("walks every step of a new project and saves each to its settings", async () => {
    const { settings, saved } = openSetup();
    // The only harness is picked without asking.
    expect(await screen.findByRole("heading", { name: "Skills" })).toBeInTheDocument();
    expect(settings.projectSetups.get(ID)?.steps).toEqual({ harness: "done" });
    await press("Skip");
    expect(await screen.findByRole("heading", { name: "Extensions" })).toBeInTheDocument();
    await press("Save and continue");

    expect(await screen.findByLabelText("Test")).toHaveValue("just test");
    const lint = screen.getByLabelText("Lint");
    await userEvent.clear(lint);
    await userEvent.type(lint, "just lint");
    expect(screen.getByRole("button", { name: /^Use bun run lint/ })).toBeInTheDocument();
    await press("Save and continue");

    expect(await screen.findByLabelText("Install command")).toHaveValue(
      "bun install --frozen-lockfile",
    );
    const file = screen.getByLabelText("Another file to copy");
    await userEvent.type(file, "../secrets{Enter}");
    expect(await screen.findByText(/^Enter a path inside the repo/)).toBeInTheDocument();
    await userEvent.clear(file);
    await userEvent.type(file, ".env{Enter}");
    await userEvent.click(screen.getByRole("checkbox", { name: "packages/web/.env.local" }));
    await press("Save and finish");

    const summary = await screen.findByRole("list", { name: "Setup" });
    expect(within(summary).getByText("just test; just lint")).toBeInTheDocument();
    expect(within(summary).getAllByText("Skipped")).toHaveLength(1);
    expect(settings.projectSetups.get(ID)?.phase).toBe("done");
    expect(saved()).toMatchObject({
      harness: "pi",
      checkCommands: { test: "just test", lint: "just lint" },
      worktreeSetup: { install: "bun install --frozen-lockfile", copyFiles: [".env"] },
    });
  });

  it("offers to switch off the extensions that do not fit, for this project only", async () => {
    const { settings, saved } = openSetup({ steps: { harness: "done", "pi:skills": "done" } });
    const card = await screen.findByRole("region", { name: "2 extensions don’t fit canopy" });
    expect(within(card).getByText(/^Adds a tool named todo/)).toBeInTheDocument();
    expect(saved()?.extensions).toEqual({});

    await userEvent.click(within(card).getByRole("button", { name: "Switch off all 2" }));
    await waitFor(() => expect(saved()?.extensions).toEqual({ "status-line": false, todo: false }));
    expect(screen.queryByRole("region", { name: /fit canopy/ })).toBeNull();
    expect(settings.global.extensions).toEqual({});
    // What the checks could not decide stays on.
    expect(screen.getByRole("switch", { name: "condensed-milk" })).toBeChecked();
    expect(screen.getByText("Not sure")).toBeInTheDocument();
  });

  it("offers to switch off the skills that do not fit", async () => {
    const settings = createSettingsMockState();
    const [skill] = settings.skills;
    if (skill === undefined) throw new Error("the mock has no skills");
    settings.fit = {
      extensions: {},
      skills: { [skill.path]: { verdict: "off", reason: "Uses a tool that is not there" } },
    };
    const { saved } = openSetup({ steps: { harness: "done" }, settings });
    const card = await screen.findByRole("region", { name: "1 skill doesn’t fit canopy" });
    await userEvent.click(within(card).getByRole("button", { name: "Switch it off" }));
    await waitFor(() => expect(saved()?.skills).toEqual({ [skill.name]: "off" }));
  });

  it("asks for the harness when one is broken, and says how to fix it", async () => {
    const settings = createSettingsMockState();
    const ready = settings.harnesses;
    settings.harnesses = [
      {
        state: "failed",
        harness: "pi",
        reason: "The pi settings did not load.",
        fixHint: "Try again, then restart canopy.",
      },
    ];
    openSetup({ settings });
    expect(await screen.findByRole("radio", { name: /^pi/ })).toBeDisabled();
    expect(screen.getByText("Try again, then restart canopy.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(settings.projectSetups.get(ID)?.steps).toEqual({});

    settings.harnesses = ready;
    await press("Check again");
    expect(await screen.findByRole("heading", { name: "Skills" })).toBeInTheDocument();
    expect(settings.projectSetups.get(ID)?.steps).toEqual({ harness: "done" });
  });

  it("leaves for the project on Finish later, and opens where it stopped", async () => {
    const { router, settings } = openSetup({ steps: PI_DONE });
    expect(await screen.findByRole("heading", { name: "Checks" })).toBeInTheDocument();
    await press("Finish later");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${ID}`));
    expect(settings.projectSetups.get(ID)?.phase).toBe("paused");
  });

  it("offers a paused setup in Settings", async () => {
    const settings = createSettingsMockState();
    settings.projectSetups.set(ID, { phase: "paused", steps: PI_DONE });
    const app = renderApp({ path: `/p/${ID}/settings`, api: { signedIn: true, settings } });
    stop = () => app.server.close();
    const prompt = await screen.findByRole("complementary", { name: "Project setup" });
    expect(within(prompt).queryByRole("button", { name: "Dismiss" })).toBeNull();
    await userEvent.click(within(prompt).getByRole("link", { name: "Finish setup" }));
    expect(await screen.findByRole("heading", { name: "Checks" })).toBeInTheDocument();
  });

  it("finds, previews and adds a skill from one field, and Skip keeps it (PS-2a)", async () => {
    const { settings } = openSetup({ steps: { harness: "done" } });
    const field = await screen.findByRole("searchbox");
    const skills = await screen.findByRole("list", { name: "Skills" });
    const before = within(skills).getAllByRole("listitem").length;
    await userEvent.type(field, "react-best");
    const hit = await screen.findByRole("button", { name: /^react-best-practices/ });
    expect(screen.getByText("No skill you have matches “react-best”.")).toBeInTheDocument();
    await userEvent.click(hit);
    await press("Add to this project");
    expect(await screen.findByText(/^Added react-best-practices/)).toBeInTheDocument();
    expect(field).toHaveValue("");
    const list = await screen.findByRole("list", { name: "Skills" });
    expect(
      await within(list).findByRole("button", { name: /^Uninstall .*react-best-practices/ }),
    ).toBeInTheDocument();
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThanOrEqual(before);
    await press("Skip · keeps 1 added skill");
    expect(await screen.findByRole("heading", { name: "Extensions" })).toBeInTheDocument();
    expect(settings.projectSetups.get(ID)?.steps).toMatchObject({ "pi:skills": "skipped" });
  });

  it("takes a pasted source without searching, and says so when the catalog is down", async () => {
    openSetup({ steps: { harness: "done" } });
    const field = await screen.findByRole("searchbox");
    await userEvent.type(field, "down");
    expect(await screen.findByText(/^The catalog didn’t answer. Paste a source/)).toBeVisible();
    await userEvent.clear(field);
    await userEvent.type(field, "acme/agent-skills{Enter}");
    expect(screen.queryByRole("region", { name: "From the catalog" })).toBeNull();
    const preview = await screen.findByRole("region", { name: "Preview of acme/agent-skills" });
    expect(await within(preview).findAllByRole("checkbox")).toHaveLength(3);
    await userEvent.click(within(preview).getByRole("button", { name: "Close" }));
    expect(preview).not.toBeInTheDocument();
  });

  it("shows the setup agent's proposals on their steps, and applies what is accepted (PS-1a)", async () => {
    const { settings, saved } = openSetup({ steps: { harness: "done" } });
    await userEvent.click(await screen.findByRole("button", { name: /^Setup agent/ }));
    await press("Propose a setup");
    // jsdom has no layout, so the virtual transcript in the sheet stays empty here.
    expect(await screen.findByRole("dialog", { name: /3 changes to review/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    // A skill opens its preview first, and counts as accepted once it is installed.
    const skill = await screen.findByRole("group", { name: /acme\/agent-skills$/ });
    await userEvent.click(within(skill).getByRole("button", { name: "Preview" }));
    const statusOf = (id: string) =>
      settings.projectSetups.get(ID)?.proposals?.find((one) => one.id === id)?.status;
    const preview = await screen.findByRole("region", { name: "Preview of acme/agent-skills" });
    expect(statusOf("sp-3")).toBe("pending");
    await userEvent.click(await within(preview).findByRole("button", { name: /^Add/ }));
    await waitFor(() => expect(statusOf("sp-3")).toBe("accepted"));

    await press("4 Checks, 1 to review");
    const lint = await screen.findByRole("group", { name: "Setup agent: Lint, just lint" });
    expect(within(lint).getByText("just lint", { selector: "p code" })).toBeInTheDocument();
    await userEvent.click(within(lint).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(screen.getByLabelText("Lint")).toHaveValue("just lint"));
    expect(lint).not.toBeInTheDocument();
    expect(saved()?.checkCommands.lint).toBe("just lint");

    await press("5 Worktree setup, 1 to review");
    const file = await screen.findByRole("group", { name: /packages\/server\/\.env$/ });
    await userEvent.click(within(file).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(file).not.toBeInTheDocument());
    expect(screen.queryByRole("checkbox", { name: "packages/server/.env" })).toBeNull();
    expect(statusOf("sp-2")).toBe("rejected");
  });

  it("keeps the saved checks when a skill mode changes after them", async () => {
    const { saved } = openSetup({ steps: { ...PI_DONE, "pi:skills": "todo" } });
    expect(await screen.findByRole("list", { name: "Skills" })).toBeInTheDocument();
    await press("4 Checks");
    await screen.findByLabelText("Test");
    await press("Save and continue");
    const skills = await screen.findByRole("list", { name: "Skills" });
    const [off] = within(skills).getAllByRole("radio", { name: "Off" });
    if (off === undefined) throw new Error("no skill mode to press");
    const before = JSON.stringify(saved()?.skills);
    await userEvent.click(off);
    await waitFor(() => expect(JSON.stringify(saved()?.skills)).not.toBe(before));
    expect(saved()?.checkCommands).toMatchObject({ test: "just test" });
  });
});
