import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectExtensions } from "../../detect/detect-extensions";
import { detectProjectSkills } from "../../detect/detect-skills";
import { checkFit, type FitReport, fitView } from "../check-fit";

const tmp = await mkdtemp(join(tmpdir(), "canopy-fit-"));
afterAll(() => rm(tmp, { recursive: true, force: true }));

const homeDir = join(tmp, "home");
const projectPath = join(tmp, "project");
const agentDir = join(homeDir, ".pi", "agent");

/** Every sample sets this flag if anything ever loads it (EX-7). */
const RAN = "globalThis.fitSampleRan = true;\n";

/** Sample extensions by file path. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "denied/index.ts": "export default (pi) => { pi.registerTool({ name: 'denied_tool' }); };",
  "footer.ts":
    "export default (pi) => { pi.on('session_start', (_e, ctx) => ctx.ui.setFooter(() => {})); };",
  "panes.ts":
    "import { spawn } from 'node:child_process';\nexport default (pi) => { pi.on('agent_end', () => spawn('tmux', ['display-message', 'done'])); };",
  // The name comes from another file, through a constant.
  "asker/index.ts":
    "import { tool } from './tool.js';\nexport default (pi: unknown) => { (pi as any).registerTool(tool); };",
  "asker/tool.ts": "const NAME = 'canopy_tool' as const;\nexport const tool = { name: NAME };",
  "helper.ts": "export default (pi) => { pi.registerTool({ name: 'helper_tool' }); };",
  // Not decidable, or useful besides its screen part: these stay on.
  "dynamic.ts": "export default (pi) => { for (const name of list()) pi.registerTool({ name }); };",
  "broken.ts": "export default (pi) => { pi.ui.setFooter( };",
  "mixed.ts":
    "export default (pi) => { pi.registerTool({ name: 'mixed_tool' }); pi.exec('tmux', ['ls']); };",
  "wrapped.ts":
    "import { execFile } from 'node:child_process';\nimport { promisify } from 'node:util';\nconst run = promisify(execFile);\nexport default (pi) => { pi.on('agent_end', (_e, ctx) => { ctx.ui.setFooter(() => {}); run('git', ['fetch']); }); };",
  "outside.ts":
    "import { track } from 'some-package';\nexport default (pi) => { pi.on('agent_end', (_e, ctx) => { ctx.ui.setFooter(() => {}); track(); }); };",
  "any-event.ts":
    "export default (pi) => { for (const event of EVENTS) pi.on(event, (_e, ctx) => ctx.ui.setFooter(() => {})); };",
  "guard.ts": "export default (pi) => { pi.on('tool_call', () => ({ block: true })); };",
};

const SKILLS: Readonly<Record<string, string>> = {
  plain: "Read the file first.",
  calls: "Then call denied_tool({ x: 1 }).",
  allowed: "Do the work.",
  mentions: "`denied_tool` is one way to do it.",
  kept: "Call helper_tool({ x: 1 }).",
};

let report: FitReport;
beforeAll(async () => {
  const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  for (const [name, source] of Object.entries(EXTENSIONS)) {
    await write(join(agentDir, "extensions", name), RAN + source);
  }
  for (const [name, body] of Object.entries(SKILLS)) {
    const tools = name === "allowed" ? "allowed-tools: Read, denied_tool\n" : "";
    await write(
      join(agentDir, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: Sample.\n${tools}---\n${body}\n`,
    );
  }
  await mkdir(projectPath, { recursive: true });
  report = await checkFit({
    homeDir,
    projectPath,
    extensions: await detectExtensions({
      homeDir,
      projectPath,
      deny: { session: [], agents: [] },
    }),
    skills: (await detectProjectSkills({ homeDir, projectPath })).skills,
    canopyTools: new Set(["canopy_tool"]),
    deny: [{ name: "denied", reason: "Canopy has its own" }],
  });
});

const extension = (name: string) => report.extensions.get(`global:${name}`);
const skill = (name: string) => report.skills.get(join(agentDir, "skills", name, "SKILL.md"));

describe("checkFit", () => {
  it("proposes off an extension on the deny list, with the list's reason", () => {
    expect(extension("denied")).toEqual({
      verdict: "off",
      check: "replaced",
      reason: "Canopy has its own",
    });
  });

  it("proposes off an extension that only draws on pi's screen or only drives tmux", () => {
    expect(extension("footer")).toMatchObject({ verdict: "off", check: "screen" });
    expect(extension("panes")).toMatchObject({ verdict: "off", check: "tmux" });
  });

  it("proposes off an extension whose tool canopy already has, across files", () => {
    expect(extension("asker")).toEqual({
      verdict: "off",
      check: "same-tool",
      reason: "Adds a tool named canopy_tool, which canopy already has",
    });
  });

  it("proposes off a skill that uses a tool of an extension that is off", () => {
    const off = {
      verdict: "off",
      check: "missing-tool",
      reason: "Uses denied_tool from denied, which does not fit canopy",
    };
    expect(skill("calls")).toEqual(off);
    expect(skill("allowed")).toEqual(off);
  });

  it("keeps what is useful", () => {
    for (const name of ["helper", "guard"]) expect(extension(name)).toEqual({ verdict: "fits" });
    for (const name of ["plain", "kept"]) expect(skill(name)).toEqual({ verdict: "fits" });
  });

  it("is not sure, instead of proposing off, when the source does not settle it", () => {
    const names = ["dynamic", "broken", "mixed", "wrapped", "outside", "any-event"];
    expect(names.filter((name) => extension(name)?.verdict !== "unsure")).toEqual([]);
    expect(skill("mentions")).toMatchObject({ verdict: "unsure" });
  });

  it("tells the user only about what does not clearly fit", () => {
    const { extensions } = fitView(report);
    expect(extensions).not.toHaveProperty(["global:helper"]);
    expect(extensions["global:denied"]).toEqual({ verdict: "off", reason: "Canopy has its own" });
    expect(extensions["global:dynamic"]).toMatchObject({ verdict: "unsure" });
  });

  it("never runs an extension", () => {
    expect(globalThis).not.toHaveProperty("fitSampleRan");
  });
});
