import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
} from "@pi-canopy/shared/contract/threads/image-attachment";
import { describe, expect, it } from "vitest";
import { checkFiles, readFiles } from "../attachments";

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
        file("big.png", "image/png", MAX_IMAGE_BYTES + 1),
      ],
      0,
    );
    expect(accepted.map((f) => f.name)).toEqual(["a.png", "b.jpg", "c.gif", "d.webp"]);
    expect(errors).toEqual([
      "e.svg isn't a PNG, JPEG, GIF or WebP image.",
      "big.png is 5.0 MB; images can be at most 5 MB.",
    ]);
  });

  it("accepts an image of exactly the size limit", () => {
    const { accepted } = checkFiles([file("edge.png", "image/png", MAX_IMAGE_BYTES)], 0);
    expect(accepted).toHaveLength(1);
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
