import type { SkillPreview } from "@pi-canopy/shared/contract/installs/install";
import { projectExtensionsKey } from "@/features/settings/queries";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { globalWrites } from "../global-confirm";
import { safeHref } from "../package-preview";
import { openAddDialog, previewSource, renderAddDialog } from "../render-add-dialog";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start(...args: Parameters<typeof renderAddDialog>) {
  const rendered = renderAddDialog(...args);
  server = rendered.server;
  return rendered;
}

describe("safeHref", () => {
  it("keeps http(s) links and drops every other scheme", () => {
    expect(safeHref("https://github.com/acme/pi-hello")).toBe("https://github.com/acme/pi-hello");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("not a url")).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});

describe("package preview and install (W3, FR-9, FR-14)", () => {
  it("shows manifest, dependencies and flagged scripts; scripts stay off by default", async () => {
    const { state, queryClient } = start("package");
    queryClient.setQueryData(projectExtensionsKey("p1"), { extensions: [] });
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-postinstall-demo");

    expect(within(dialog).getByRole("heading", { name: "pi-postinstall-demo" })).toBeVisible();
    expect(within(dialog).getByText(/"themes"/)).toBeVisible();
    expect(within(dialog).getByText("node-addon-api")).toBeVisible();
    const scripts = within(dialog).getByRole("list", { name: "Scripts" });
    expect(within(scripts).getAllByText("Runs on install")).toHaveLength(2);
    const toggle = within(dialog).getByRole("switch", { name: "Run install scripts" });
    expect(toggle).not.toBeChecked();
    expect(within(dialog).queryByText(/run code on this computer/)).toBeNull();

    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText("Installed")).toBeVisible();
    expect(state.installs[0]?.scriptsAllowed).toBe(false);
    expect(queryClient.getQueryState(projectExtensionsKey("p1"))?.isInvalidated).toBe(true);
  });

  it("warns once scripts are turned on and sends scriptsAllowed", async () => {
    const { state } = start("package");
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-postinstall-demo");
    await userEvent.click(within(dialog).getByRole("switch", { name: "Run install scripts" }));
    expect(within(dialog).getByText(/run code on this computer/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    await within(dialog).findByText("Installed");
    expect(state.installs[0]?.scriptsAllowed).toBe(true);
  });

  it("has no scripts switch when the package has no lifecycle scripts", async () => {
    start("package");
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-hello");
    expect(within(dialog).queryByRole("switch")).toBeNull();
  });

  it("shows the output tail when the install fails, and Retry previews again", async () => {
    const { state } = start("package");
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-broken");
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText(/npm error code E404/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(await within(dialog).findByRole("button", { name: "Install" })).toBeVisible();
    // The failed preview was consumed; Retry staged a fresh one.
    expect([...state.previews.keys()]).toEqual(["preview-2"]);
    expect(state.installs[0]?.previewId).toBe("preview-1");
  });
});

describe("global install confirmation (W4)", () => {
  it("needs the separate confirm, names the path and pinned version, and sends globalConfirmed", async () => {
    const { state } = start("package", { scope: "global" });
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-hello@0.4.2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));

    expect(await within(dialog).findByText("Install this package globally?")).toBeVisible();
    expect(within(dialog).getByText(/runs code in all of them/)).toBeVisible();
    expect(within(dialog).getByText("0.4.2")).toBeVisible();
    expect(within(dialog).getByText(/\/settings\.json$/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    const confirm = within(dialog).getByRole("button", { name: "Install globally" });
    expect(confirm).toBeDisabled();
    expect(state.installs).toHaveLength(0);

    await userEvent.click(within(dialog).getByRole("checkbox", { name: /I understand/ }));
    await userEvent.click(confirm);
    expect(await within(dialog).findByText("Installed")).toBeVisible();
    expect(state.installs[0]?.globalConfirmed).toBe(true);
  });

  it("Cancel returns to the preview with the user's choices kept", async () => {
    const { state } = start("package", { scope: "global" });
    const dialog = await openAddDialog();
    await previewSource(dialog, "npm:pi-postinstall-demo");
    await userEvent.click(within(dialog).getByRole("switch", { name: "Run install scripts" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Install" }));
    expect(await within(dialog).findByText(/install scripts will run/i)).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).getByRole("switch", { name: "Run install scripts" })).toBeChecked();
    expect(state.installs).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("lists a renamed skill's folder for a global skill install", () => {
    const preview: SkillPreview = {
      harness: "pi",
      kind: "skill",
      previewId: "p",
      source: "acme/agent-skills",
      commit: "abc",
      target: { scope: "global" },
      expiresAt: 0,
      items: [
        {
          name: "code-review",
          description: "",
          skillMd: "",
          files: [],
          targetPath: "/home/sam/.pi/agent/skills/code-review",
          clash: "target",
        },
      ],
    };
    expect(
      globalWrites(preview, {
        picks: [{ name: "code-review", rename: "code-review-2" }],
        scriptsAllowed: false,
      }),
    ).toEqual(["/home/sam/.pi/agent/skills/code-review-2"]);
  });
});
