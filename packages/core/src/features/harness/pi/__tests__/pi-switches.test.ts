/** Settings' switches on a real pi host: what a session loads when it starts, forks and reopens. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SkillModes, Switches } from "@pi-canopy/shared/settings/project-settings";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { PiHarness } from "../pi-harness";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);
/** Each test starts real host processes. */
const HOST_TIMEOUT = 60_000;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A scripted agent dir under a short root (host socket paths stay under 104 bytes). */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ps-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "repo");
  const loads = join(root, "loads.txt");
  mkdirSync(cwd);
  write(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  write(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "s1" }),
  );
  const harnesses: PiHarness[] = [];
  cleanups.push(async () => {
    await harnesses.at(-1)?.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    cwd,
    agentDir,
    /** An extension that notes each session it loads in. */
    extension(path: string, name: string): void {
      write(
        path,
        `import { appendFileSync } from "node:fs";
export default function () { appendFileSync(${JSON.stringify(loads)}, ${JSON.stringify(`${name}\n`)}); }
`,
      );
    },
    /** The extensions loaded since the last call, by name. */
    loaded(): string[] {
      const names = readFileSync(loads, "utf8").split("\n").filter(Boolean);
      writeFileSync(loads, "");
      return names.toSorted();
    },
    harness(switches: (cwd: string) => { extensions: Switches; skills: SkillModes }): PiHarness {
      const harness = new PiHarness({
        dataDir: join(root, "data"),
        logsDir: join(root, "logs"),
        log: silent,
        agentDir,
        switches,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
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
      harnesses.push(harness);
      return harness;
    },
  };
}

async function started(harness: PiHarness, cwd: string): Promise<SessionId> {
  const result = await harness.start({
    cwd,
    systemPrompt: "Be brief.",
    tools: [],
    guard: writesIn(cwd),
    process: "shared",
  });
  if (!result.ok) throw new Error(result.error.reason);
  return result.value;
}

async function say(harness: PiHarness, sessionId: SessionId, text: string): Promise<void> {
  const sent = await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse(text),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
  if (!sent.ok) throw new Error(sent.error.kind);
  await expect
    .poll(
      async () => {
        const now = await harness.activity({ sessionId });
        return now.ok ? now.value.kind : now.error.kind;
      },
      { timeout: 10_000 },
    )
    .toBe("idle");
}

it(
  "leaves a switched-off extension out of the next session that starts, forks or reopens",
  async () => {
    const { cwd, agentDir, extension, loaded, harness } = fixture();
    extension(join(agentDir, "extensions", "guard.ts"), "global guard");
    extension(join(cwd, ".pi", "extensions", "guard", "index.ts"), "project guard");
    // On canopy's own deny list, so its switch changes nothing.
    extension(join(agentDir, "extensions", "idle", "index.ts"), "idle");
    let extensions: Switches = { "global:idle": true };
    const asked: string[] = [];
    const switches = (folder: string) => {
      asked.push(folder);
      return { extensions, skills: {} };
    };
    const pi = harness(switches);

    const sessionId = await started(pi, cwd);
    expect(loaded()).toEqual(["global guard", "project guard"]);
    expect(asked).toEqual([cwd]);

    extensions = { "global:guard": false };
    // The running session keeps what it loaded.
    await say(pi, sessionId, "say hello");
    expect(loaded()).toEqual([]);
    const fork = pi.capabilities.fork;
    if (!fork.on) throw new Error("pi forks");
    expect((await fork.fork({ sessionId, guard: writesIn(cwd), process: "shared" })).ok).toBe(true);
    expect(loaded()).toEqual(["project guard"]);

    await pi.shutdown();
    extensions = { "project:guard": false };
    const after = harness(switches);
    expect(
      (await after.attach({ sessionId, tools: [], guard: writesIn(cwd), process: "shared" })).ok,
    ).toBe(true);
    // No host held it, so the session sleeps until something is sent.
    expect(loaded()).toEqual([]);
    await say(after, sessionId, "say hello again");
    expect(loaded()).toEqual(["global guard"]);

    extensions = {};
    await started(after, cwd);
    expect(loaded()).toEqual(["global guard", "project guard"]);
  },
  HOST_TIMEOUT,
);

/** What the probe extension saw at the start of a run. */
const SeenSchema = z.object({
  systemPrompt: z.string(),
  prompt: z.string(),
  commands: z.array(z.string()),
});

it(
  "lists an auto skill, keeps a manual one for /skill:name and drops one that is off",
  async () => {
    const { root, cwd, agentDir, harness } = fixture();
    const seenPath = join(root, "seen.json");
    write(
      join(agentDir, "extensions", "probe.ts"),
      `import { writeFileSync } from "node:fs";
export default function (pi) {
  pi.on("before_agent_start", (event) => {
    const commands = pi.getCommands().map((command) => command.name);
    const { systemPrompt, prompt } = event;
    writeFileSync(${JSON.stringify(seenPath)}, JSON.stringify({ systemPrompt, prompt, commands }));
  });
}
`,
    );
    const skill = (name: string, extra = "") =>
      write(
        join(agentDir, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: About ${name}.\n${extra}---\n\nSteps of ${name}.\n`,
      );
    skill("listed");
    skill("shy", "disable-model-invocation: true\n");
    skill("by-hand");
    skill("unset");
    skill("gone");
    const pi = harness(() => ({
      extensions: {},
      skills: { listed: "auto", shy: "auto", "by-hand": "manual", gone: "off" },
    }));
    const sessionId = await started(pi, cwd);

    await say(pi, sessionId, "/skill:by-hand go");

    const seen = SeenSchema.parse(JSON.parse(readFileSync(seenPath, "utf8")));
    expect(seen.systemPrompt).toContain("About listed.");
    for (const name of ["shy", "by-hand", "unset", "gone"]) {
      expect(seen.systemPrompt).not.toContain(`About ${name}.`);
    }
    expect(seen.prompt).toContain("Steps of by-hand.");
    const ours = ["listed", "shy", "by-hand", "unset", "gone"].map((name) => `skill:${name}`);
    expect(ours.filter((name) => seen.commands.includes(name))).toEqual([
      "skill:listed",
      "skill:shy",
      "skill:by-hand",
      "skill:unset",
    ]);
  },
  HOST_TIMEOUT,
);
