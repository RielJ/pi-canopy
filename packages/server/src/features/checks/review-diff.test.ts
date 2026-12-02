import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, tempDir } from "@/features/build/testing/git-fixture";
import { parseNumstat, rankFiles, readReviewDiff, withheldReason } from "./review-diff";

describe("parseNumstat", () => {
  it("reads text and binary entries", () => {
    expect(parseNumstat("3\t1\tsrc/a.ts\0-\t-\tlogo.png\0")).toEqual([
      { path: "src/a.ts", added: 3, deleted: 1 },
      { path: "logo.png", added: undefined, deleted: undefined },
    ]);
  });
});

describe("withheldReason", () => {
  const file = (path: string, added = 10) => ({ path, added, deleted: 0 });

  it("withholds lockfiles, binaries, generated files, fixtures and huge files", () => {
    expect(withheldReason(file("pnpm-lock.yaml"))).toBe("lockfile");
    expect(withheldReason(file("backend/uv.lock"))).toBe("lockfile");
    expect(withheldReason({ path: "img/logo.png", added: undefined, deleted: undefined })).toBe(
      "binary",
    );
    expect(withheldReason(file("dist/app.min.js"))).toBe("generated");
    expect(withheldReason(file("backend/routing/tests/fixtures/tomtom/a.json"))).toBe("fixture");
    expect(withheldReason(file("src/__snapshots__/x.test.ts.snap"))).toBe("fixture");
    expect(withheldReason(file("src/big.ts", 5_000))).toBe("over 2000 changed lines");
  });

  it("shows ordinary source, config and docs", () => {
    expect(withheldReason(file("frontend/src/features/plan/presets.tsx"))).toBeUndefined();
    expect(withheldReason(file("package.json"))).toBeUndefined();
    expect(withheldReason(file("README.md"))).toBeUndefined();
  });
});

describe("rankFiles", () => {
  it("ranks files the bars name, then the bars' words, then the brief and note, then the rest", () => {
    const ranked = rankFiles(
      [
        "backend/config/settings.py",
        "backend/core/cache.py",
        "frontend/src/shared/ui/select.tsx",
        "frontend/src/shared/map/map-shell.tsx",
        "frontend/src/features/routes/route-layer.ts",
        "frontend/src/features/trip-form/fields/presets.tsx",
        "frontend/src/app/plan-page.tsx",
      ],
      {
        bars: [
          "Clicking the preset in presets.tsx draws one Route on the map and fits the map to it.",
        ],
        // Thread 5868: a seams table in the brief named most backend files, and those
        // crowded out the files the bar is about.
        mentions:
          "Seams: backend/core/cache.py, backend/config/settings.py. I wired plan-page.tsx.",
      },
    );
    expect(ranked).toEqual([
      "frontend/src/features/trip-form/fields/presets.tsx",
      "frontend/src/shared/map/map-shell.tsx",
      "frontend/src/features/routes/route-layer.ts",
      "backend/config/settings.py",
      "backend/core/cache.py",
      "frontend/src/app/plan-page.tsx",
      "frontend/src/shared/ui/select.tsx",
    ]);
  });
});

describe("readReviewDiff", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("reads a diff over 1 MiB, withholds the noise and shows the bar's files first", async () => {
    dir = await tempDir("review-diff-");
    const repo = await createFixture(join(dir, "repo"));
    await repo.write("README.md", "hello\n");
    const startSha = repo.commit("init");
    // A minified recorded response: one 3 MB line, as TomTom fixtures are.
    await repo.write("tests/fixtures/route.json", `{"points":"${"x".repeat(3_000_000)}"}\n`);
    await repo.write("pnpm-lock.yaml", "lockfileVersion: 9\n".repeat(50_000));
    await repo.write("aaa/settings.py", "DEBUG = True\n");
    await repo.write("src/map/route-layer.ts", "export const layer = 1;\n");
    repo.commit("work");

    const result = await readReviewDiff({
      worktree: repo.path,
      startSha,
      bars: ["The map draws the route."],
      mentions: "",
    });

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.diff.indexOf("src/map/route-layer.ts")).toBeLessThan(
      result.diff.indexOf("aaa/settings.py"),
    );
    expect(result.diff).toContain("+export const layer = 1;");
    expect(result.diff).not.toContain("xxxxxxxxxx");
    expect(result.diff).toContain("pnpm-lock.yaml (lockfile, +50000 −0)");
    expect(result.diff).toContain("tests/fixtures/route.json (fixture, +1 −0)");
    expect(result.diff.length).toBeLessThan(10_000);
  });

  it("fails when git cannot read the changes", async () => {
    const result = await readReviewDiff(
      { worktree: "/nowhere", startSha: "abc", bars: ["x"], mentions: "" },
      async () => ({ kind: "failed" }),
    );
    expect(result).toEqual({ kind: "failed" });
  });
});
