/**
 * The scripted model as a user extension file, for tests that spawn a real host process: put
 * `export { default } from "<this file>"` in the test agent dir's `extensions/`. Sessions on
 * `SCRIPTED_MODEL_REF` then run offline.
 *
 * A prompt in `SCENARIOS` plays its steps, one per model request after it; any other prompt gets
 * `ok`, and a compaction's summary request gets `SUMMARY`. The `probe` tool returns `PROBE_OUTPUT`.
 * The `pick` tool asks `ctx.ui.select` for one of `PICK_OPTIONS` and returns `picked <choice>`, or
 * `picked nothing` when the dialog was refused.
 * The server's golden live-view fixtures were captured from the same scenarios on Pi Durable
 * (`packages/server/src/features/engine/live/fixtures/`).
 */
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ScriptedProvider, type ScriptStep } from "./scripted-provider";

export const PROBE_OUTPUT = "PROBE OUTPUT";
export const PICK_TITLE = "Pick a color";
export const PICK_OPTIONS = ["red", "blue"];

export const SCENARIOS: Readonly<Record<string, readonly ScriptStep[]>> = {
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
  /** Answers after a minute, or ends `aborted` as soon as the run is aborted. */
  "wait a minute": [{ kind: "text", text: "Done waiting.", delayMs: 60_000 }],
};

const provider = new ScriptedProvider();
provider.fallback = (request) => {
  if (/summar/i.test(request.system)) return { kind: "text", text: "SUMMARY" };
  const steps = SCENARIOS[request.lastUserText];
  return steps?.[request.answersSinceUser] ?? { kind: "text", text: "ok" };
};

/** The `probe` and `pick` tools, also for in-process test hosts (`createTestHost`). */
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
};

const extension: ExtensionFactory = (pi) => {
  provider.factory(pi);
  registerTestTools(pi);
};

export default extension;
