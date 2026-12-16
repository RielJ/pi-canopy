import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ORIGINAL_SNIPPET, PATCHED_SNIPPET, patchLoaderSource } from "../extension-cache-patch";

const CHILD = fileURLToPath(new URL("../fixtures/extension-cache-child.ts", import.meta.url));

function runChild(mode: "bundled" | "hook" | "control" | "changed") {
  // Resolve tsx from this package: `--import tsx` resolves from the cwd.
  const out = execFileSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), CHILD, mode],
    {
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  return JSON.parse(out.trim().split("\n").at(-1) ?? "{}");
}

describe("patchLoaderSource", () => {
  const wrap = (body: string) =>
    `function useExtensionCacheCwd(cwd) {\n    const resolvedCwd = resolvePath(cwd);\n${body}    extensionCacheCwd = resolvedCwd;\n}\n`;

  it("replaces the cache flush and nothing else", () => {
    const result = patchLoaderSource(wrap(ORIGINAL_SNIPPET));
    expect(result.outcome).toBe("applied");
    expect(result.source).toBe(wrap(PATCHED_SNIPPET));
  });

  it("matches a reformatted flush", () => {
    const reformatted =
      "  if (extensionCacheCwd !== undefined &&\n      !pathsEqual(extensionCacheCwd, resolvedCwd)) { clearExtensionCache(); }\n";
    expect(patchLoaderSource(wrap(reformatted)).outcome).toBe("applied");
  });

  it("reports source that is already patched", () => {
    expect(patchLoaderSource(wrap(PATCHED_SNIPPET)).outcome).toBe("already-patched");
  });

  it("leaves changed code alone", () => {
    const changed = wrap("    if (cacheCwd !== cwd) resetCache();\n");
    expect(patchLoaderSource(changed)).toEqual({ source: changed, outcome: "not-found" });
  });
});

describe("one extension evaluation across sessions in two cwds", () => {
  it("through the pnpm patch of the bundled SDK", () => {
    expect(runChild("bundled")).toEqual({ hook: null, evaluations: 1, errors: [] });
  });

  it("through the load hook on an unpatched loader", () => {
    expect(runChild("hook")).toEqual({ hook: "applied", evaluations: 1, errors: [] });
  });

  it("evaluates twice without the patch (the bug this guards)", () => {
    expect(runChild("control")).toEqual({ hook: null, evaluations: 2, errors: [] });
  });

  it("loads a changed loader unpatched and says so", () => {
    expect(runChild("changed")).toEqual({ hook: "not-found", evaluations: 2, errors: [] });
  });
});
