import { describe, expect, it } from "vitest";
import {
  ImageAttachmentSchema,
  MAX_IMAGES_PER_MESSAGE,
  MAX_IMAGE_BYTES,
  MAX_SEND_MESSAGE_BODY_BYTES,
  base64Length,
  decodedBase64Bytes,
  validateImageAttachment,
} from "../image-attachment";
import { SendMessageRequestSchema } from "../endpoints";

/** A 1×1 transparent PNG. */
const png = {
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
};
const requestId = "req-1";

/** Base64 text that decodes to exactly `bytes` bytes. */
function base64OfSize(bytes: number): string {
  return Buffer.alloc(bytes).toString("base64");
}

describe("decodedBase64Bytes", () => {
  it("matches Buffer's decoded length for every padding case", () => {
    for (const n of [0, 1, 2, 3, 4, 5, 1000]) {
      const data = base64OfSize(n);
      expect(decodedBase64Bytes(data)).toBe(n);
      expect(data.length).toBe(base64Length(n));
    }
  });
});

describe("validateImageAttachment", () => {
  it("accepts an allowed image and reports its decoded size", () => {
    expect(validateImageAttachment(png)).toEqual({
      ok: true,
      mimeType: "image/png",
      bytes: Buffer.from(png.data, "base64").length,
    });
  });

  it("accepts an image at exactly the size limit", () => {
    const check = validateImageAttachment({
      mimeType: "image/webp",
      data: base64OfSize(MAX_IMAGE_BYTES),
    });
    expect(check).toEqual({ ok: true, mimeType: "image/webp", bytes: MAX_IMAGE_BYTES });
  });

  it("rejects a mime type outside the allowlist", () => {
    for (const mimeType of ["image/svg+xml", "image/heic", "application/pdf", "IMAGE/PNG"]) {
      const check = validateImageAttachment({ ...png, mimeType });
      expect(check.ok ? "ok" : check.error.code).toBe("unsupported_mime");
    }
  });

  it("rejects an image one byte over the limit", () => {
    const check = validateImageAttachment({
      mimeType: "image/jpeg",
      data: base64OfSize(MAX_IMAGE_BYTES + 1),
    });
    expect(check).toMatchObject({
      ok: false,
      error: { code: "too_large", bytes: MAX_IMAGE_BYTES + 1 },
    });
  });

  it("rejects a data: URL, non-base64 text, and empty data", () => {
    for (const data of [`data:image/png;base64,${png.data}`, "not base64!", ""]) {
      const check = validateImageAttachment({ mimeType: "image/png", data });
      expect(check.ok ? "ok" : check.error.code).toBe("invalid_base64");
    }
  });
});

describe("ImageAttachmentSchema", () => {
  it("accepts a valid image and rejects a bad one", () => {
    expect(ImageAttachmentSchema.safeParse(png).success).toBe(true);
    expect(ImageAttachmentSchema.safeParse({ ...png, mimeType: "image/bmp" }).success).toBe(false);
  });
});

describe("SendMessageRequestSchema with images", () => {
  it("accepts images with no text", () => {
    const body = SendMessageRequestSchema.parse({ requestId, images: [png] });
    expect(body.text).toBe("");
    expect(body.images).toHaveLength(1);
  });

  it("accepts text with images", () => {
    expect(
      SendMessageRequestSchema.safeParse({ requestId, text: "what is this?", images: [png] })
        .success,
    ).toBe(true);
  });

  it("rejects a bad mime type", () => {
    const result = SendMessageRequestSchema.safeParse({
      requestId,
      text: "hi",
      images: [{ ...png, mimeType: "image/tiff" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an oversized image", () => {
    const result = SendMessageRequestSchema.safeParse({
      requestId,
      text: "hi",
      images: [{ mimeType: "image/png", data: base64OfSize(MAX_IMAGE_BYTES + 1) }],
    });
    expect(result.success).toBe(false);
  });

  it(`rejects ${MAX_IMAGES_PER_MESSAGE + 1} images`, () => {
    const images = Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, () => png);
    expect(SendMessageRequestSchema.safeParse({ requestId, images }).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ requestId, images: images.slice(1) }).success).toBe(
      true,
    );
  });

  it("rejects empty text with no images", () => {
    expect(SendMessageRequestSchema.safeParse({ requestId, text: "  " }).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ requestId, text: "", images: [] }).success).toBe(
      false,
    );
    expect(SendMessageRequestSchema.safeParse({ requestId }).success).toBe(false);
  });
});

describe("MAX_SEND_MESSAGE_BODY_BYTES", () => {
  it("fits the largest valid image payload", () => {
    const images = MAX_IMAGES_PER_MESSAGE * base64Length(MAX_IMAGE_BYTES);
    expect(MAX_SEND_MESSAGE_BODY_BYTES).toBeGreaterThanOrEqual(images + 1024 * 1024);
  });
});
