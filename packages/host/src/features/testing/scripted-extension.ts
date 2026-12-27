/**
 * The scripted model as a user extension file, for tests that spawn a real host process: put
 * `export { default } from "<this file>"` in the test agent dir's `extensions/`. Sessions on
 * `SCRIPTED_MODEL_REF` then run offline.
 *
 * A prompt in `SCENARIOS` plays its steps, one per model request after it; any other prompt gets
 * `ok`, and a compaction's summary request gets `SUMMARY`. The `probe` tool returns `PROBE_OUTPUT`.
 * The `pick` tool asks `ctx.ui.select` for one of `PICK_OPTIONS` and returns `picked <choice>`, or
 * `picked nothing` when the dialog was refused. The `confirm` tool asks `ctx.ui.confirm` with
 * `CONFIRM_TITLE` and returns `confirmed yes` or `confirmed no`. `plan_multi` starts a scripted
 * background run (`scripted-background-run.ts`). The pi-tree acceptance test's prompts play the
 * steps in `scripted-tree.ts`.
 */
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BACKGROUND_TASK, registerScriptedPlanMulti } from "./scripted-background-run";
import { ScriptedProvider, type ScriptStep } from "./scripted-provider";
import { SCROLL_SCENARIOS } from "./scripted-scroll";
import { treeScenario } from "./scripted-tree";

export const PROBE_OUTPUT = "PROBE OUTPUT";
export const PICK_TITLE = "Pick a color";
export const PICK_OPTIONS = ["red", "blue"];
export const CONFIRM_TITLE = "Delete the scratch file?";

export const SCENARIOS: Readonly<Record<string, readonly ScriptStep[]>> = {
  ...SCROLL_SCENARIOS,
  "say hello": [{ kind: "text", text: "Hello from the script." }],
  "use the probe": [
    { kind: "tools", calls: [{ name: "probe", arguments: {}, id: "call_probe" }] },
    { kind: "text", text: "The probe said PROBE OUTPUT." },
  ],
  "fail now": [{ kind: "error", message: "scripted failure" }],
  /** Waits on an extension dialog: `ctx.ui.select` inside the `pick` tool. */
  "pick a color": [
    { kind: "tools", calls: [{ name: "pick", arguments: {}, id: "call_pick" }] },
    { kind: "text", text: "Thanks." },
  ],
  /** Waits on a yes/no dialog: `ctx.ui.confirm` inside the `confirm` tool. */
  "confirm it": [
    { kind: "tools", calls: [{ name: "confirm", arguments: {}, id: "call_confirm" }] },
    { kind: "text", text: "Confirmed." },
  ],
  /** Calls `canopy_echo`, a canopy proxy tool the test's session must offer. */
  "echo through canopy": [
    {
      kind: "tools",
      calls: [{ name: "canopy_echo", arguments: { text: "hi" }, id: "call_echo" }],
    },
    { kind: "text", text: "Echoed." },
  ],
  /** Starts two background planners (`scripted-background-run.ts`) and ends its turn. */
  "plan in the background": [
    {
      kind: "tools",
      calls: [{ name: "plan_multi", arguments: { task: BACKGROUND_TASK }, id: "call_plan" }],
    },
    { kind: "text", text: "The planners are running." },
  ],
  /** Busy for a moment, so a test can message a running session. */
  "wait a moment": [{ kind: "text", text: "Waited.", delayMs: 1_500 }],
  /** Answers after a minute, or ends `aborted` as soon as the run is aborted. */
  "wait a minute": [{ kind: "text", text: "Done waiting.", delayMs: 60_000 }],
  /** Browser journey `core`: the first part shows 3 s before the second. */
  "answer in two parts": [
    {
      kind: "tools",
      text: "Part one is here.",
      calls: [{ name: "probe", arguments: {}, id: "call_parts" }],
    },
    { kind: "text", text: "Part two is here.", delayMs: 3_000 },
  ],
  /** Browser journey `setup`: the setup agent's starter prompt. The write must be refused. */
  "Look through this repo and propose what each setup step should have.": [
    { kind: "tools", calls: [{ name: "read_setup", arguments: {}, id: "call_read_setup" }] },
    {
      kind: "tools",
      calls: [
        {
          name: "write",
          arguments: { path: "setup-agent-wrote.txt", content: "no\n" },
          id: "call_setup_write",
        },
        {
          name: "propose_setup",
          arguments: {
            step: "checks",
            field: "lint",
            to: "true --lint",
            why: "`package.json` has no lint script.",
          },
          id: "call_propose_setup",
        },
      ],
    },
    { kind: "text", text: "I proposed a lint command." },
  ],
  /** Browser journey `restart`: the server restarts between the two parts. */
  "answer over a restart": [
    {
      kind: "tools",
      text: "Part one is here.",
      calls: [{ name: "probe", arguments: {}, id: "call_restart" }],
    },
    { kind: "text", text: "Part two is here.", delayMs: 20_000 },
  ],
  /**
   * Browser journey `restart`: the session asks where to build. `scripted-tree.ts` holds the write
   * that follows the choice, which the guard asks the user about first.
   */
  "write outside the folder": [
    {
      kind: "tools",
      calls: [
        {
          name: "propose_build",
          arguments: { recommend: "project_folder", reason: "It is one small file." },
          id: "call_outside_build",
        },
      ],
    },
    { kind: "text", text: "Choose where I build." },
  ],
  /** Browser journey `file-viewer`: a path that exists in its repo, and one that does not. */
  "Open `src/verify.ts:3-5` and `nope/missing.ts`": [
    { kind: "text", text: "See `src/verify.ts:3-5` and `nope/missing.ts`. Both paths are named." },
  ],
};

const provider = new ScriptedProvider();
provider.fallback = (request) => {
  if (/summar/i.test(request.system)) return { kind: "text", text: "SUMMARY" };
  const steps = SCENARIOS[request.lastUserText] ?? treeScenario(request.lastUserText);
  return steps?.[request.answersSinceUser] ?? { kind: "text", text: "ok" };
};

/** The `probe`, `pick` and `confirm` tools, also for in-process test hosts (`createTestHost`). */
export const registerTestTools: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "probe",
    label: "Probe",
    description: "Return a fixed string.",
    parameters: Type.Object({}),
    execute: async () => ({ content: [{ type: "text", text: PROBE_OUTPUT }], details: undefined }),
  });
  pi.registerTool({
    name: "pick",
    label: "Pick",
    description: "Ask the user to pick a color.",
    parameters: Type.Object({}),
    execute: async (_id, _params, signal, _onUpdate, ctx) => {
      const choice = await ctx.ui.select(PICK_TITLE, PICK_OPTIONS, signal ? { signal } : {});
      return {
        content: [{ type: "text", text: `picked ${choice ?? "nothing"}` }],
        details: undefined,
      };
    },
  });
  pi.registerTool({
    name: "confirm",
    label: "Confirm",
    description: "Ask the user a yes/no question.",
    parameters: Type.Object({}),
    execute: async (_id, _params, signal, _onUpdate, ctx) => {
      const yes = await ctx.ui.confirm(
        CONFIRM_TITLE,
        "It only exists for this test.",
        signal ? { signal } : {},
      );
      return {
        content: [{ type: "text", text: `confirmed ${yes ? "yes" : "no"}` }],
        details: undefined,
      };
    },
  });
};

/** Browser journey `session`: `/greet` asks a yes/no question, and yes sends "say hello". */
const registerGreetCommand: ExtensionFactory = (pi) => {
  pi.registerCommand("greet", {
    description: "Say hello, after asking",
    handler: async (_args, ctx) => {
      const yes = await ctx.ui.confirm(CONFIRM_TITLE, "It only exists for this test.");
      if (yes) pi.sendUserMessage("say hello");
    },
  });
};

const extension: ExtensionFactory = async (pi) => {
  await provider.factory(pi);
  await registerTestTools(pi);
  await registerGreetCommand(pi);
  await registerScriptedPlanMulti(pi);
};

export default extension;
