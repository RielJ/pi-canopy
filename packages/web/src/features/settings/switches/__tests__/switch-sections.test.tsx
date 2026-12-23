import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState, type SettingsMockState } from "@/mocks/settings-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../settings-page";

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
  const label = within(list).getByText(name, { selector: "label, span" });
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

  it("filters by mode, counts each mode within the scope, and a second press clears it", async () => {
    renderPage("project", (state) => {
      state.global = { ...state.global, skills: { tdd: "off" } };
      const ship = state.projectSettings.get("p-ship");
      if (ship === undefined) throw new Error("the mock has no p-ship settings");
      state.projectSettings.set("p-ship", { ...ship, skills: { design: "auto" } });
    });
    await screen.findByRole("radiogroup", { name: "design" });
    const modes = screen.getByRole("radiogroup", { name: "Filter by mode" });
    const shownNames = () =>
      within(screen.getByRole("list", { name: "Skills" }))
        .getAllByRole("listitem")
        .map((item) => item.querySelector("[data-row-name]")?.textContent);
    expect(within(modes).getByRole("radio", { name: "Off 1" })).toBeInTheDocument();
    expect(within(modes).getByRole("radio", { name: "Manual 3" })).toBeInTheDocument();
    expect(within(modes).getByRole("radio", { name: "Auto 1" })).toBeInTheDocument();

    await userEvent.click(within(modes).getByRole("radio", { name: "Off 1" }));
    expect(shownNames()).toEqual(["tdd"]);
    await userEvent.click(within(modes).getByRole("radio", { name: "Auto 1" }));
    expect(shownNames()).toEqual(["design"]);

    // The scope filter narrows the mode counts, and the mode filter narrows the scope counts.
    const scopes = screen.getByRole("radiogroup", { name: "Show skills" });
    expect(within(scopes).getByRole("radio", { name: "All 1" })).toBeInTheDocument();
    await userEvent.click(within(scopes).getByRole("radio", { name: /^Local/ }));
    expect(within(modes).getByRole("radio", { name: "Auto 0" })).toBeInTheDocument();
    expect(within(modes).getByRole("radio", { name: "Manual 1" })).toBeInTheDocument();
    expect(screen.getByText("No skills match these filters.")).toBeInTheDocument();

    // Pressing the picked mode again shows every mode.
    await userEvent.click(within(modes).getByRole("radio", { name: "Auto 0" }));
    expect(shownNames()).toEqual(["pi-durable"]);
  });

  it("pages a long list 10 at a time, and the scope filter starts over at page one", async () => {
    renderPage("project", (state) => {
      const [template] = state.skills;
      if (template === undefined) throw new Error("the mock has no skills");
      const extra = Array.from({ length: 20 }, (_, i) => ({
        ...template,
        name: `extra-${String(i + 1).padStart(2, "0")}`,
        path: `/skills/extra-${i + 1}/SKILL.md`,
      }));
      state.skills = [...state.skills, ...extra];
    });
    await screen.findByRole("radiogroup", { name: "tdd" });
    const pages = screen.getByRole("navigation", { name: "Skills pages" });
    expect(within(pages).getByText("1–10 of 25")).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Skills" })).getAllByRole("listitem"),
    ).toHaveLength(10);
    expect(screen.getByRole("button", { name: "Previous page of skills" })).toBeDisabled();

    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      scrolled.push(this);
    });
    await userEvent.click(screen.getByRole("button", { name: "Next page of skills" }));
    expect(within(pages).getByText("11–20 of 25")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next page of skills" }));
    expect(within(pages).getByText("21–25 of 25")).toBeInTheDocument();
    // The short last page would leave the reader below the list, so the section's top comes back.
    await waitFor(() => expect(scrolled).toContain(screen.getByRole("region", { name: "Skills" })));
    scroll.mockRestore();
    expect(screen.queryByRole("radiogroup", { name: "tdd" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next page of skills" })).toBeDisabled();

    const filter = screen.getByRole("radiogroup", { name: "Show skills" });
    await userEvent.click(within(filter).getByRole("radio", { name: /Global/ }));
    expect(within(pages).getByText("1–10 of 24")).toBeInTheDocument();
    await userEvent.click(within(filter).getByRole("radio", { name: /Local/ }));
    expect(screen.queryByRole("navigation", { name: "Skills pages" })).toBeNull();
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
  it("shows each extension's level, its skipped calls, and an on-by-default switch", async () => {
    renderPage("project");
    const guard = await screen.findByRole("switch", { name: "guard" });
    expect(guard).toBeChecked();
    expect(row("Extensions", "guard").getByText("On by default.")).toBeInTheDocument();
    expect(row("Extensions", "guard").getByText("Supported")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("Partial")).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("registerShortcut")).toBeInTheDocument();
    expect(row("Extensions", "status-line").getByText("Unsupported")).toBeInTheDocument();
    expect(screen.getByText(/Changes apply to new threads\./)).toBeInTheDocument();
  });

  it("shows why a denied extension never loads, instead of a switch", async () => {
    renderPage("project", (state) => {
      state.extensions = state.extensions.map((extension) =>
        extension.id === "guard"
          ? { ...extension, denied: "canopy owns worktrees" }
          : extension.id === "todo"
            ? { ...extension, denied: "replaced", builtIn: "pi-canopy's todo tool" }
            : extension,
      );
    });
    await screen.findByRole("switch", { name: "status-line" });
    expect(screen.queryByRole("switch", { name: "guard" })).toBeNull();
    expect(
      row("Extensions", "guard").getByText("Never loads in threads: canopy owns worktrees."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "todo" })).toBeNull();
    expect(
      row("Extensions", "todo").getByText("Built in: threads run pi-canopy's todo tool instead."),
    ).toBeInTheDocument();
  });

  it("suggests on a project what to switch off, and changes nothing by itself", async () => {
    const { state } = renderPage("project", (mock) => {
      mock.extensions = mock.extensions.map((extension) =>
        extension.id === "guard" ? { ...extension, agentsWithout: "it stops the host" } : extension,
      );
    });
    await screen.findAllByText("Suggested: off");
    expect(row("Extensions", "todo").getByText(/^Adds a tool named todo/)).toBeInTheDocument();
    expect(row("Extensions", "condensed-milk").getByText("Not sure")).toBeInTheDocument();
    expect(
      row("Extensions", "guard").getByText(/^Only your session loads it, not its agents/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /fit canopy/ })).toBeNull();
    expect(state.projectSettings.get("p-ship")?.extensions).toEqual({});

    await userEvent.click(screen.getByRole("switch", { name: "todo" }));
    await waitFor(() => expect(row("Extensions", "todo").queryByText("Suggested: off")).toBeNull());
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

  it("pages more than 10 extensions and shows no pager when they fit", async () => {
    renderPage("project", (state) => {
      const [template] = state.extensions;
      if (template === undefined) throw new Error("the mock has no extensions");
      const extra = Array.from({ length: 20 }, (_, i) => ({
        ...template,
        id: `extra-${String(i + 1).padStart(2, "0")}`,
        path: `/extensions/extra-${i + 1}.ts`,
      }));
      state.extensions = [...state.extensions, ...extra];
    });
    await screen.findByRole("switch", { name: "guard" });
    const pages = screen.getByRole("navigation", { name: "Extensions pages" });
    expect(within(pages).getByText(/^1–10 of \d+$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next page of extensions" }));
    expect(within(pages).getByText(/^11–20 of \d+$/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "guard" })).toBeNull();
    expect(screen.getByRole("switch", { name: "extra-10" })).toBeInTheDocument();
  });

  it("shows no pager when every extension fits on one page", async () => {
    renderPage("project");
    await screen.findByRole("switch", { name: "guard" });
    expect(screen.queryByRole("navigation", { name: "Extensions pages" })).toBeNull();
  });

  it("writes the project's extensions switch", async () => {
    const { state } = renderPage("project");
    await userEvent.click(await screen.findByRole("switch", { name: "guard" }));
    await waitFor(() =>
      expect(state.projectSettings.get("p-ship")?.extensions).toEqual({ guard: false }),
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
