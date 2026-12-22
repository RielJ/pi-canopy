import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkInstalled, checkLoggedIn } from "../health";
import type { KeptModels } from "../models/host-model-list";
import { loadPiModels } from "../models/pi-models";

let agentDir: string;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pi-health-"));
});
afterEach(() => {
  rmSync(agentDir, { recursive: true, force: true });
});

async function loggedIn(env: NodeJS.ProcessEnv = {}, listed?: KeptModels) {
  return checkLoggedIn({
    models: await loadPiModels({ agentDir, env }),
    agentDir,
    listedByHost: async () => listed,
  });
}

describe("checkInstalled", () => {
  it("accepts a bundled SDK that resolves", () => {
    expect(
      checkInstalled({ source: "bundled", version: "1.10.0", reason: "no-install", note: "" }),
    ).toBeUndefined();
  });

  it("names the release whose files are gone, with a fix hint", () => {
    const missing = checkInstalled({
      source: "installed",
      version: "1.9.0",
      releaseDir: join(agentDir, "install", "releases", "1.9.0"),
      entry: join(agentDir, "install", "releases", "1.9.0", "nope.js"),
    });
    expect(missing).toMatchObject({ kind: "unavailable" });
    expect(missing?.reason).toContain("1.9.0");
    expect(missing?.fixHint).toContain("Install pi");
  });
});

describe("checkLoggedIn", () => {
  it("reports logged out when no provider has credentials, with a hint to log in", async () => {
    const out = await loggedIn();
    expect(out).toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("logged out"),
    });
    expect(out?.fixHint).toContain("/login");
  });

  it("is logged in with a credential in pi's auth.json", async () => {
    writeFileSync(
      join(agentDir, "auth.json"),
      JSON.stringify({ anthropic: { type: "api_key", key: "sk-test" } }),
    );
    expect(await loggedIn()).toBeUndefined();
  });

  it("is logged in with a provider key in the environment", async () => {
    expect(await loggedIn({ ANTHROPIC_API_KEY: "sk-test" })).toBeUndefined();
  });

  it("does not judge extensions without a current list from a host", async () => {
    mkdirSync(join(agentDir, "extensions"));
    writeFileSync(join(agentDir, "extensions", "mine.ts"), "export default () => {};\n");
    expect(await loggedIn()).toBeUndefined();
    expect(await loggedIn({}, { models: [], isCurrent: false })).toBeUndefined();
    expect(await loggedIn({}, { models: [], isCurrent: true })).toMatchObject({
      kind: "unavailable",
    });
  });
});
