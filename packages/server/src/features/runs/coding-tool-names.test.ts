/**
 * Pins the tool names pi-durable's `CodingTools` brings. The runs feature reserves them from the
 * registrations (`reservedToolNames`), so a pi-durable bump that adds or renames one shows here.
 */
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { describe, expect, it } from "vitest";

describe("CodingTools", () => {
  it("provides read, write, edit and bash", () => {
    expect((CodingTools.tools ?? []).map((tool) => tool.name).sort()).toEqual([
      "bash",
      "edit",
      "read",
      "write",
    ]);
  });
});
