import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
} from "@pi-canopy/shared/threads/image-attachment";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkFiles, MAX_SOURCE_BYTES, readFiles } from "../attachments";

function file(name: string, type: string, size = 4): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe("checkFiles", () => {
  it("accepts the shared image types and names each rejected file", () => {
    const { accepted, errors } = checkFiles(
      [
        file("a.png", "image/png"),
        file("b.jpg", "image/jpeg"),
        file("c.gif", "image/gif"),
        file("d.webp", "image/webp"),
        file("e.svg", "image/svg+xml"),
        file("big.png", "image/png", MAX_SOURCE_BYTES + 1),
      ],
      0,
    );
    expect(accepted.map((f) => f.name)).toEqual(["a.png", "b.jpg", "c.gif", "d.webp"]);
    expect(errors).toEqual([
      "e.svg isn't a PNG, JPEG, GIF or WebP image.",
      "big.png is 50.0 MB; images can be at most 50 MB.",
    ]);
  });

  it("keeps only the room left given the images already attached", () => {
    const files = [file("1.png", "image/png"), file("2.png", "image/png")];
    const { accepted, errors } = checkFiles(files, MAX_IMAGES_PER_MESSAGE - 1);
    expect(accepted.map((f) => f.name)).toEqual(["1.png"]);
    expect(errors).toEqual([
      `A message can carry at most ${MAX_IMAGES_PER_MESSAGE} images; 1 not added.`,
    ]);
  });
});

describe("readFiles", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // These tests have no canvas; the `core` journey does this with a real image.
  it("makes an image over the upload limit smaller, as JPEG when PNG stays too large", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 6000, height: 3000, close() {} }));
    const context = { drawImage: vi.fn<() => void>(), fillRect: vi.fn<() => void>() };
    const canvas = {
      getContext: () => context,
      toBlob: (done: (blob: Blob) => void, type: string) =>
        done(new Blob([type === "image/png" ? new Uint8Array(MAX_IMAGE_BYTES) : "hi"], { type })),
    };
    vi.stubGlobal("document", { createElement: () => canvas });
    const { added, errors } = await readFiles([file("big.png", "image/png", MAX_IMAGE_BYTES + 1)]);
    expect(errors).toEqual([]);
    expect(added[0]).toMatchObject({ name: "big.png", mimeType: "image/jpeg", data: "aGk=" });
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2000, 1000);
  });

  it("returns plain base64 and a data URL preview", async () => {
    const { added, errors } = await readFiles([new File(["hi"], "hi.png", { type: "image/png" })]);
    expect(errors).toEqual([]);
    expect(added[0]).toMatchObject({
      name: "hi.png",
      mimeType: "image/png",
      data: "aGk=",
      previewUrl: "data:image/png;base64,aGk=",
    });
  });
});
