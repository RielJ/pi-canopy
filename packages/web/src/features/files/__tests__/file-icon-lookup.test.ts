import { describe, expect, it } from "vitest";
import { fileIconId } from "../file-icon-lookup";

describe("fileIconId", () => {
  it("prefers an exact file name over its extension", () => {
    expect(fileIconId("package.json")).toBe("nodejs");
    expect(fileIconId("tsconfig.json")).toBe("tsconfig");
    expect(fileIconId("other.json")).toBe("json");
  });

  it("prefers a compound extension over the last one", () => {
    expect(fileIconId("a.test.ts")).toBe("test-ts");
    expect(fileIconId("types.d.ts")).toBe("typescript-def");
    expect(fileIconId("a.ts")).toBe("typescript");
  });

  it("ignores letter case and leading folders", () => {
    expect(fileIconId("src/app/README.MD")).toBe("readme");
    expect(fileIconId("docs\\Main.TSX")).toBe("react_ts");
    expect(fileIconId("a/b/Dockerfile")).toBe("docker");
  });

  it("handles hidden files", () => {
    expect(fileIconId(".gitignore")).toBe("git");
    expect(fileIconId(".env.local")).toBe("tune");
  });

  it("falls back to a plain file", () => {
    expect(fileIconId("notes.unknownext")).toBe("file");
    expect(fileIconId("LICENSEE")).toBe("file");
    expect(fileIconId("")).toBe("file");
    expect(fileIconId("constructor")).toBe("file");
  });
});
