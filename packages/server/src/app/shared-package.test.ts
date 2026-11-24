import { describe, expect, it } from "vitest";
import { ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";

// Guards the workspace link: server compiles shared from source with its own `@/*` paths.
describe("@pi-canopy/shared", () => {
  it("resolves from the server package", () => {
    expect(ThreadDocSchema.safeParse({ kind: "head" }).success).toBe(false);
  });
});
