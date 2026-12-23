/** The support level of extensions, read from a real pi host that loaded them for a session. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import type { DetectedExtension } from "../../port/extensions";
import { PiHarness } from "../pi-harness";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("reads each extension's level from a running host, and none before one runs", async () => {
  // A short root: host socket paths stay under 104 bytes.
  const root = mkdtempSync(join(tmpdir(), "px-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "repo");
  const loads = join(root, "loads.txt");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  mkdirSync(cwd);
  const harness = new PiHarness({
    dataDir: join(root, "data"),
    logsDir: join(root, "logs"),
    log: silent,
    agentDir,
    env: {
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
    },
    resolveRelease: () => ({
      source: "bundled",
      version: "1.10.0",
      reason: "no-install",
      note: "",
    }),
  });
  cleanups.push(async () => {
    await harness.shutdown();
    rmSync(root, { recursive: true, force: true });
  });

  const extension = (name: string, body: string): DetectedExtension => {
    const path = join(agentDir, "extensions", `${name}.ts`);
    writeFileSync(
      path,
      `import { appendFileSync } from "node:fs";
export default function (pi) {
  appendFileSync(${JSON.stringify(loads)}, "${name}\\n");
  ${body}
}
`,
    );
    return { id: `global:${name}`, path, source: "global", scope: "global", installedBy: "local" };
  };
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  const shortcut = `pi.registerShortcut("ctrl+k", { handler: () => {} });`;
  const full = extension("full", `pi.on("turn_end", () => {});`);
  const detected = [
    full,
    extension("partial", `pi.registerCommand("go", { handler: async () => {} }); ${shortcut}`),
    extension("terminal-only", shortcut),
    extension("broken", `throw new Error("boom");`),
  ];
  const levels = async () =>
    Object.fromEntries(
      (await harness.withExtensionSupport(detected)).map(({ id, support }) => [id, support]),
    );

  expect(Object.values(await levels())).toEqual([undefined, undefined, undefined, undefined]);

  const started = await harness.start({
    cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard: writesIn(cwd),
    model: { provider: "scripted", id: "s1" },
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const loaded = readFileSync(loads, "utf8");
  expect(await levels()).toEqual({
    "global:full": { level: "supported", skipped: [] },
    "global:partial": { level: "partial", skipped: ["registerShortcut(ctrl+k)"] },
    "global:terminal-only": { level: "unsupported", skipped: ["registerShortcut(ctrl+k)"] },
    "global:broken": { level: "unsupported", skipped: [] },
  });
  // Asking ran no extension again.
  expect(readFileSync(loads, "utf8")).toBe(loaded);

  // Changed since it loaded.
  const later = new Date(Date.now() + 60_000);
  utimesSync(full.path, later, later);
  expect((await levels())["global:full"]).toBeUndefined();
}, 60_000);
