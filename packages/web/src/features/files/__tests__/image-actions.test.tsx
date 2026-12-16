import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageActions, imageFilename } from "../image-actions";

const PNG_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

/** A ClipboardItem stand-in that keeps what it was given. */
class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
}

describe("imageFilename", () => {
  it.each([
    ["image/png", 1, "image-1.png"],
    ["image/jpeg", 2, "image-2.jpg"],
    ["image/webp", 3, "image-3.webp"],
    ["image/gif", 4, "image-4.gif"],
    ["image/svg+xml", 5, "image-5.svg"],
    ["application/octet-stream", 6, "image-6.png"],
  ])("%s #%i → %s", (mimeType, index, expected) => {
    expect(imageFilename({ mimeType, index })).toBe(expected);
  });
});

describe("ImageActions", () => {
  it("hides Copy image when the browser cannot copy images", () => {
    Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
    render(<ImageActions src={PNG_URL} mimeType="image/png" index={1} />);
    expect(screen.queryByRole("button", { name: "Copy image" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download image" })).toBeInTheDocument();
  });

  it("copies the image as a PNG ClipboardItem", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const write = vi
      .fn<(items: FakeClipboardItem[]) => Promise<void>>()
      .mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
    render(<ImageActions src={PNG_URL} mimeType="image/png" index={1} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy image" }));
    });
    expect(write).toHaveBeenCalledTimes(1);
    const [item] = write.mock.calls[0]![0];
    expect(Object.keys(item!.items)).toEqual(["image/png"]);
    const blob = await item!.items["image/png"];
    expect(blob?.type).toBe("image/png");
    expect(screen.getByRole("button", { name: "Copy image" })).toHaveAttribute(
      "data-copied",
      "true",
    );
  });

  it("downloads as image-<n>.<ext> from the MIME type", async () => {
    // jsdom has no object URLs.
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const jpeg = PNG_URL.replace("image/png", "image/jpeg");
    render(<ImageActions src={jpeg} mimeType="image/jpeg" index={3} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Download image" }));
    });
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0];
    if (!(anchor instanceof HTMLAnchorElement)) throw new Error("no anchor clicked");
    expect(anchor.download).toBe("image-3.jpg");
    expect(anchor.href).toBe("blob:x");
  });
});
