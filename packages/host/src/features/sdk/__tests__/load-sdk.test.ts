import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CHILD = fileURLToPath(new URL("../fixtures/load-sdk-child.ts", import.meta.url));

function runChild(agentDir: string) {
  const out = execFileSync("bun", [CHILD, agentDir], { encoding: "utf8", timeout: 30_000 });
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
    const sdkDir = bundledSdkDir();
    const { version } = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8"));
    const scope = join(agentDir, "install", "releases", version, "node_modules", "@earendil-works");
    mkdirSync(scope, { recursive: true });
    symlinkSync(sdkDir, join(scope, "pi-coding-agent"));
    writeFileSync(join(agentDir, "install", "current-version"), `${version}\n`);
    expect(runChild(agentDir)).toEqual({
      source: "installed",
      version,
      extensionCache: "already-patched",
      patched: true,
      hasSdk: true,
    });
  });

  it("falls back to the bundled SDK with no installed pi", () => {
    expect(runChild(mkdtempSync(join(tmpdir(), "canopy-load-sdk-")))).toEqual({
      source: "bundled",
      version: "1.12.0",
      extensionCache: "already-patched",
      patched: true,
      hasSdk: true,
    });
  });
});
