import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CHILD = fileURLToPath(new URL("../fixtures/load-sdk-child.ts", import.meta.url));
const HOST_TSCONFIG = fileURLToPath(new URL("../../../../tsconfig.json", import.meta.url));

function runChild(agentDir: string) {
  const out = execFileSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), CHILD, agentDir],
    {
      encoding: "utf8",
      timeout: 30_000,
      // tsx reads `@/` paths from the tsconfig in cwd; vitest may run from the repo root.
      env: { ...process.env, TSX_TSCONFIG_PATH: HOST_TSCONFIG },
    },
  );
  return JSON.parse(out.trim().split("\n").at(-1) ?? "{}");
}

/** The bundled SDK's package folder, to stand in for an installed release. */
function bundledSdkDir(): string {
  // The package exports no `./package.json`; climb from the entry (`<pkg>/dist/index.js`).
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  return realpathSync(dirname(dirname(entry)));
}

describe("loadSdk in a fresh process", () => {
  it("loads an installed release in range from its release folder", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "canopy-load-sdk-"));
    const scope = join(
      agentDir,
      "install",
      "releases",
      "1.10.0",
      "node_modules",
      "@earendil-works",
    );
    mkdirSync(scope, { recursive: true });
    symlinkSync(bundledSdkDir(), join(scope, "pi-coding-agent"));
    writeFileSync(join(agentDir, "install", "current-version"), "1.10.0\n");
    expect(runChild(agentDir)).toEqual({
      source: "installed",
      version: "1.10.0",
      extensionCache: "already-patched",
      patched: true,
      hasSdk: true,
    });
  });

  it("falls back to the bundled SDK with no installed pi", () => {
    expect(runChild(mkdtempSync(join(tmpdir(), "canopy-load-sdk-")))).toEqual({
      source: "bundled",
      version: "1.10.0",
      extensionCache: "already-patched",
      patched: true,
      hasSdk: true,
    });
  });
});
