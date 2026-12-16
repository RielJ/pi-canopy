import { describe, expect, it } from "vitest";
import { ProjectSettingsSchema } from "../../projects/settings";
import { PreviewCommandsSchema, previewCommandFor } from "../preview";

describe("preview commands", () => {
  it("default to none in project settings", () => {
    const settings = ProjectSettingsSchema.parse({ name: "app", baseBranch: "main" });
    expect(settings.previews).toEqual([]);
  });

  it("refuse two entries with the same name, whatever the case", () => {
    const result = PreviewCommandsSchema.safeParse([
      { name: "dev", command: "pnpm dev" },
      { name: "Dev", command: "pnpm dev --host" },
    ]);
    expect(result.success).toBe(false);
  });

  it.each(["../other", "/abs", "a/../../b"])("refuse a folder outside the repo: %s", (cwd) => {
    expect(PreviewCommandsSchema.safeParse([{ name: "dev", command: "x", cwd }]).success).toBe(
      false,
    );
  });

  it("accept a folder inside the repo", () => {
    expect(
      PreviewCommandsSchema.parse([{ name: "web", command: "pnpm dev", cwd: "frontend" }]),
    ).toEqual([{ name: "web", command: "pnpm dev", cwd: "frontend" }]);
  });

  it("put the port in place of every {port}", () => {
    expect(previewCommandFor("vite --port {port} --hmr {port}", 7431)).toBe(
      "vite --port 7431 --hmr 7431",
    );
  });
});
