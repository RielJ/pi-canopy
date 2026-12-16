import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ResponsivePanel } from "../responsive-panel";

function stubPhone(phone: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: phone && query === "(max-width: 767px)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function renderOpen(children: ReactNode) {
  render(
    <ResponsivePanel
      panel={{ open: true, setOpen: () => {}, returnTo: { current: null } }}
      title="Tags"
      description="Edit this chat's tags."
    >
      {children}
    </ResponsivePanel>,
  );
  return screen.getByRole("dialog", { name: "Tags" });
}

// Like the chat tag editor: a removable chip comes before the input.
const tagEditor = (
  <>
    <button type="button" aria-label="Remove tag docs">
      ×
    </button>
    <input aria-label="Add a tag" />
  </>
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ResponsivePanel initial focus", () => {
  it("focuses the first field, not a remove button, in the phone sheet", async () => {
    stubPhone(true);
    const panel = renderOpen(tagEditor);
    expect(panel).toHaveAttribute("data-side", "bottom");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Add a tag" })).toHaveFocus());
  });

  it("focuses the first field in the desktop dialog", async () => {
    stubPhone(false);
    renderOpen(tagEditor);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Add a tag" })).toHaveFocus());
  });

  it("focuses the panel itself when it has no field", async () => {
    stubPhone(true);
    const panel = renderOpen(
      <button type="button" aria-label="Remove tag docs">
        ×
      </button>,
    );
    await waitFor(() => expect(panel).toHaveFocus());
    expect(screen.getByRole("button", { name: "Remove tag docs" })).not.toHaveFocus();
  });

  it("skips disabled fields", async () => {
    stubPhone(true);
    renderOpen(
      <>
        <input aria-label="Locked" disabled />
        <textarea aria-label="Note" />
      </>,
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Note" })).toHaveFocus());
  });
});
