import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineImages } from "../inline-images";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("InlineImages copy and download (W10 item 8)", () => {
  it("offers Copy image and Download on the thumbnail and in the full-size view", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      value: { write: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) },
      configurable: true,
    });
    render(
      <InlineImages
        images={[
          { type: "image", data: PNG, mimeType: "image/png" },
          { type: "image", data: PNG, mimeType: "image/jpeg" },
        ]}
        label="from you"
      />,
    );
    const items = within(screen.getByRole("list", { name: "from you images" })).getAllByRole(
      "listitem",
    );
    expect(within(items[1]!).getByRole("button", { name: "Download image" })).toBeInTheDocument();
    expect(within(items[1]!).getByRole("button", { name: "Copy image" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Open image 2 from you full size" }));
    const dialog = await screen.findByRole("dialog", { name: "Image 2 from you" });
    expect(within(dialog).getByRole("button", { name: "Copy image" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Download image" })).toBeInTheDocument();
  });

  it("focuses the full-size view itself on open, not one of its actions", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      value: { write: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) },
      configurable: true,
    });
    render(
      <InlineImages
        images={[{ type: "image", data: PNG, mimeType: "image/png" }]}
        label="from you"
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open image 1 from you full size" }));
    const dialog = await screen.findByRole("dialog", { name: "Image 1 from you" });
    expect(dialog).toHaveFocus();

    // Tab still reaches the actions, in order.
    await userEvent.tab();
    expect(within(dialog).getByRole("button", { name: "Copy image" })).toHaveFocus();
  });

  it("hides Copy image where the browser cannot copy images", () => {
    Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
    render(
      <InlineImages
        images={[{ type: "image", data: PNG, mimeType: "image/png" }]}
        label="from you"
      />,
    );
    expect(screen.queryByRole("button", { name: "Copy image" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download image" })).toBeInTheDocument();
  });
});
