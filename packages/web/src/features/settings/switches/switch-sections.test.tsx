import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsPage } from "../settings-page";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderPage(tab: "project" | "global", edit?: (state: SettingsMockState) => void) {
  const state = createSettingsMockState();
  edit?.(state);
  server = setupServer(...createMockApi({ signedIn: true, settings: state }).handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsPage projectId="p-ship" tab={tab} />
    </QueryClientProvider>,
  );
  return { state };
}

function row(listName: string, name: string) {
  const list = screen.getByRole("list", { name: listName });
  const label = within(list).getByText(name, { selector: "label" });
  const item = label.closest("li");
  if (item === null) throw new Error(`no row for ${name}`);
  return within(item);
}

/** A skill row, found through its Off | Manual | Auto radio group, which the skill's name labels. */
function skillRow(name: string) {
  const list = screen.getByRole("list", { name: "Skills" });
  const item = within(list).getByRole("radiogroup", { name }).closest("li");
  if (item === null) throw new Error(`no row for ${name}`);
  return within(item);
}

async function modeOf(name: string) {
  const group = await screen.findByRole("radiogroup", { name });
  return within(group)
    .getAllByRole("radio")
    .find((radio) => radio.getAttribute("aria-checked") === "true")?.textContent;
}

describe("Skills section", () => {
  it("starts every skill on Manual, writes the project's mode, and Reset hands it back", async () => {
    const { state } = renderPage("project");
    expect(await modeOf("design")).toBe("Manual");
    expect(skillRow("design").queryByRole("button", { name: /global setting/ })).toBeNull();

    await userEvent.click(skillRow("design").getByRole("radio", { name: "Auto" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")?.skills).toEqual({ design: "auto" }),
    );
    expect(await modeOf("design")).toBe("Auto");

    await userEvent.click(
      skillRow("design").getByRole("button", { name: "Use the global setting for design" }),
    );
    await waitFor(() => expect(state.projectSettings.get("p-ship")?.skills).toEqual({}));
    expect(await modeOf("design")).toBe("Manual");
  });

  it("keeps every change when two modes change before the first write lands", async () => {
    const { state } = renderPage("project");
    await screen.findByRole("radiogroup", { name: "design" });
    await userEvent.click(skillRow("design").getByRole("radio", { name: "Off" }));
    await userEvent.click(skillRow("tdd").getByRole("radio", { name: "Auto" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")?.skills).toEqual({
        design: "off",
        tdd: "auto",
      }),
    );
  });

  it("shows the global mode until the project overrides it", async () => {
    renderPage("project", (state) => {
      state.global = { ...state.global, skills: { tdd: "off" } };
    });
    expect(await modeOf("tdd")).toBe("Off");
    expect(skillRow("tdd").queryByRole("button", { name: /global setting/ })).toBeNull();
  });

  it("writes the global file from the Global tab, with no Reset there", async () => {
    const { state } = renderPage("global");
    await screen.findByRole("radiogroup", { name: "tdd" });
    await userEvent.click(skillRow("tdd").getByRole("radio", { name: "Auto" }));
    await waitFor(() => expect(state.global.skills).toEqual({ tdd: "auto" }));
    expect(state.projectSettings.get("p-ship")?.skills).toEqual({});
    expect(skillRow("tdd").queryByRole("button", { name: /global setting/ })).toBeNull();
  });

  it("shows one scope chip per row and filters global and local skills", async () => {
    renderPage("project");
    await screen.findByRole("radiogroup", { name: "design" });
    expect(skillRow("design").getByText("Global")).toBeInTheDocument();
    expect(skillRow("pi-durable").getByText("Local")).toBeInTheDocument();
    expect(skillRow("design").queryByText(/Fix a bug|Design engineering/)).toBeNull();

    const filter = screen.getByRole("radiogroup", { name: "Show skills" });
    await userEvent.click(within(filter).getByRole("radio", { name: /Local/ }));
    expect(screen.queryByRole("radiogroup", { name: "design" })).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "pi-durable" })).toBeInTheDocument();

    await userEvent.click(within(filter).getByRole("radio", { name: /Global/ }));
    expect(screen.queryByRole("radiogroup", { name: "pi-durable" })).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "design" })).toBeInTheDocument();
  });

  it("opens the skill's details from Preview", async () => {
    renderPage("project");
    await screen.findByRole("radiogroup", { name: "design" });
    await userEvent.click(screen.getByRole("button", { name: "Preview design" }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveAccessibleDescription(/Design engineering for web UI/);
    expect(within(sheet).getByText(/\.pi\/agent\/skills\/design\/SKILL\.md/)).toBeInTheDocument();
    // The whole SKILL.md, rendered, without its frontmatter.
    expect(await within(sheet).findByRole("heading", { name: "Steps" })).toBeInTheDocument();
    expect(within(sheet).getByText("pnpm test")).toBeInTheDocument();
    expect(within(sheet).queryByText(/^name: design/)).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Preview design" })).toHaveFocus();
  });

  it("badges a missing skill and lists the ignored duplicates", async () => {
    renderPage("project");
    await screen.findByRole("radiogroup", { name: "release-notes" });
    expect(skillRow("release-notes").getByText("Missing")).toBeInTheDocument();
    expect(skillRow("tdd").queryByText("Missing")).not.toBeInTheDocument();
    const duplicates = screen.getByRole("list", { name: "Ignored duplicates" });
    expect(within(duplicates).getByText(/\.agents\/skills\/tdd/)).toBeInTheDocument();
  });
});

describe("Extensions section", () => {
  it("shows each extension's level, its skipped calls, and an off-by-default switch", async () => {
    renderPage("project");
    const guard = await screen.findByRole("switch", { name: "guard" });
    expect(guard).not.toBeChecked();
    expect(row("Extensions", "guard").getByText("Supported")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("Partial")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("registerShortcut")).toBeInTheDocument();
    expect(row("Extensions", "status-line").getByText("Unsupported")).toBeInTheDocument();
    expect(screen.getByText(/Changes apply to new threads\./)).toBeInTheDocument();
  });

  it("tells the user to restart when an enabled extension's tools are not loaded (F19)", async () => {
    renderPage("project", (state) => {
      state.extensions = state.extensions.map((extension) =>
        extension.id === "todo" ? { ...extension, toolsNeedRestart: true } : extension,
      );
    });
    await screen.findByRole("switch", { name: "todo" });
    expect(
      row("Extensions", "todo").getByText("Restart the server to load its tools."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Restart the server to load its tools.")).toHaveLength(1);
  });

  it("writes the project's extensions switch", async () => {
    const { state } = renderPage("project");
    await userEvent.click(await screen.findByRole("switch", { name: "guard" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")?.extensions).toEqual({ guard: true }),
    );
  });
});

describe("Skill preview", () => {
  it("says the file is gone for a missing skill instead of reading it", async () => {
    renderPage("project");
    await screen.findByRole("radiogroup", { name: "release-notes" });
    await userEvent.click(screen.getByRole("button", { name: "Preview release-notes" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getByRole("alert")).toHaveTextContent("SKILL.md is gone");
    expect(sheet.queryByRole("heading", { name: "Steps" })).toBeNull();
  });
});
