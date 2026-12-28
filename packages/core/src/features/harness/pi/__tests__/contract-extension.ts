/**
 * The contract suite's model inside a pi host: a scripted provider that plays the replies the
 * fixture (`pi-contract.test.ts`) appends to `$CANOPY_CONTRACT_DIR/replies.jsonl`, and the tools the
 * script calls (`read`, `edit`, `grep`, `bash` replace pi's), which answer with the scripted output.
 *
 * Files rather than memory: the fixture runs in the test process, the provider in a host process.
 * A `hold` block waits until `release` has more lines than holds played so far.
 */
import { spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import { z } from "zod";

export const CONTRACT_PROVIDER = "contract";
export const CONTRACT_MODEL = "c1";
export const CONTRACT_TOOLS = ["read", "edit", "grep", "bash"] as const;
/** Starts a background run that lasts until the fixture writes `runs/<runId>/finish`. */
export const BACKGROUND_TOOL = "contract_background";

/** Opens its dialogs all at once and answers with a JSON list of what they resolved with. */
export const ASK_TOOL = "contract_ask";

/** Slash commands: one that only notes it ran, one that starts a run, one that asks first. */
export const COMMANDS = {
  quiet: "contract-quiet",
  run: "contract-run",
  ask: "contract-ask-command",
} as const;

export const AskDialog = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("select"),
    title: z.string(),
    options: z.array(z.string()),
    timeout: z.number().optional(),
  }),
  z.object({ kind: z.literal("confirm"), title: z.string(), message: z.string() }),
  z.object({ kind: z.literal("input"), title: z.string(), placeholder: z.string().optional() }),
  z.object({ kind: z.literal("editor"), title: z.string(), prefill: z.string().optional() }),
]);
export type AskDialog = z.infer<typeof AskDialog>;
const AskArgs = z.object({ dialogs: z.array(AskDialog) });

function openDialog(ui: ExtensionUIContext, dialog: AskDialog): Promise<unknown> {
  switch (dialog.kind) {
    case "select":
      return ui.select(
        dialog.title,
        dialog.options,
        dialog.timeout === undefined ? {} : { timeout: dialog.timeout },
      );
    case "confirm":
      return ui.confirm(dialog.title, dialog.message);
    case "input":
      return ui.input(dialog.title, dialog.placeholder);
    case "editor":
      return ui.editor(dialog.title, dialog.prefill);
  }
}

/** The child the host tracks: named `pi`, run with `--mode json`, done once `finish` exists. */
const CHILD = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const finish = path.join(path.dirname(process.argv[process.argv.indexOf("--session") + 1]), "finish");
const timer = setInterval(() => { if (fs.existsSync(finish)) { clearInterval(timer); process.exit(0); } }, 20);
`;

const BackgroundArgs = z.object({ runId: z.string(), runKind: z.string(), label: z.string() });

function startBackground(args: z.infer<typeof BackgroundArgs>): void {
  const runDir = join(dir(), "runs", args.runId);
  mkdirSync(runDir, { recursive: true });
  const child = join(runDir, "pi");
  writeFileSync(child, CHILD);
  chmodSync(child, 0o755);
  const sessionFile = join(runDir, "member.session.jsonl");
  const manifest = join(runDir, "run.json");
  const run = {
    id: args.runId,
    kind: args.runKind,
    task: args.label,
    createdAt: new Date().toISOString(),
    members: [
      { key: "A", label: args.label, model: "contract/c1", sessionFile, status: "running" },
    ],
  };
  writeFileSync(manifest, JSON.stringify(run));
  const proc = spawn(child, ["--mode", "json", "--session", sessionFile], { stdio: "ignore" });
  proc.once("exit", () => {
    writeFileSync(
      manifest,
      JSON.stringify({
        ...run,
        deliveredAt: new Date().toISOString(),
        members: run.members.map((member) => ({ ...member, status: "done" })),
      }),
    );
  });
}

export const ScriptedReply = z.object({
  blocks: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({ type: z.literal("thinking"), text: z.string() }),
      z.object({ type: z.literal("hold") }),
    ]),
  ),
  calls: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      args: JsonObjectSchema,
      output: z.string(),
      fails: z.boolean(),
    }),
  ),
  /** The model fails with this instead of replying. */
  error: z.string().optional(),
  /** The reply's model id; default the provider's. */
  model: z.string().optional(),
  usage: z
    .object({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number().nullable(),
      cacheWrite: z.number().nullable(),
    })
    .optional(),
});
export type ScriptedReply = z.infer<typeof ScriptedReply>;

const dir = () => process.env["CANOPY_CONTRACT_DIR"] ?? "";

function lines(name: string): string[] {
  const file = join(dir(), name);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/** The next reply; the cursor lives in a file so every host shares it. */
function nextReply(): ScriptedReply {
  const cursorFile = join(dir(), "cursor");
  const at = existsSync(cursorFile) ? Number(readFileSync(cursorFile, "utf8")) : 0;
  const line = lines("replies.jsonl")[at];
  if (line === undefined) return { blocks: [{ type: "text", text: "ok" }], calls: [] };
  writeFileSync(cursorFile, String(at + 1));
  return ScriptedReply.parse(JSON.parse(line));
}

/** Waits for the next `release` line; false when aborted first. */
async function held(signal: AbortSignal | undefined): Promise<boolean> {
  const heldFile = join(dir(), "held");
  const index = lines("held").length;
  appendFileSync(heldFile, "h\n");
  while (lines("release").length <= index) {
    if (signal?.aborted === true) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

const outputs = new Map<string, { output: string; fails: boolean }>();

const extension: ExtensionFactory = (pi) => {
  pi.registerProvider(CONTRACT_PROVIDER, {
    name: "Contract",
    baseUrl: "http://127.0.0.1:9",
    apiKey: "contract-key",
    api: "contract-api",
    models: [
      {
        id: CONTRACT_MODEL,
        name: "Contract",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 4096,
      },
    ],
    streamSimple: (model, context, options) => {
      appendFileSync(
        join(dir(), "prompts"),
        `${JSON.stringify(getCurrentSystemPrompt(context.messages))}\n`,
      );
      writeFileSync(join(dir(), "last-request"), JSON.stringify(context.messages.at(-1)));
      const reply = nextReply();
      // pi needs `usage` on every reply; all zeros is how it reads "none reported" (US-2).
      const usage = reply.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const message: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: reply.model ?? model.id,
        // A null cache count is left out, as a provider that does not report it would.
        usage: {
          input: usage.input,
          output: usage.output,
          ...(usage.cacheRead === null ? {} : { cacheRead: usage.cacheRead }),
          ...(usage.cacheWrite === null ? {} : { cacheWrite: usage.cacheWrite }),
          totalTokens: usage.input + usage.output,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        } as AssistantMessage["usage"],
        stopReason: "stop",
        timestamp: Date.now(),
      };
      const stream = createAssistantMessageEventStream();
      const snapshot = () => structuredClone(message);
      const aborted = () => {
        message.stopReason = "aborted";
        stream.push({ type: "error", reason: "aborted", error: message });
        stream.end(message);
      };
      queueMicrotask(() => {
        void (async () => {
          stream.push({ type: "start", partial: snapshot() });
          if (reply.error !== undefined) {
            message.stopReason = "error";
            message.errorMessage = reply.error;
            stream.push({ type: "error", reason: "error", error: message });
            return stream.end(message);
          }
          for (const block of reply.blocks) {
            if (options?.signal?.aborted === true) return aborted();
            if (block.type === "hold") {
              if (!(await held(options?.signal))) return aborted();
              continue;
            }
            const contentIndex = message.content.length;
            if (block.type === "text") {
              const part = { type: "text" as const, text: "" };
              message.content.push(part);
              stream.push({ type: "text_start", contentIndex, partial: snapshot() });
              // One delta per text block: the suite's streaming test counts a text part per delta
              // (finding in the CP5a handoff). Thinking streams in chunks.
              for (const chunk of block.text === "" ? [] : [block.text]) {
                part.text += chunk;
                stream.push({
                  type: "text_delta",
                  contentIndex,
                  delta: chunk,
                  partial: snapshot(),
                });
              }
              stream.push({
                type: "text_end",
                contentIndex,
                content: part.text,
                partial: snapshot(),
              });
            } else {
              const part = { type: "thinking" as const, thinking: "" };
              message.content.push(part);
              stream.push({ type: "thinking_start", contentIndex, partial: snapshot() });
              for (const chunk of block.text.match(/[\s\S]{1,4}/g) ?? []) {
                part.thinking += chunk;
                stream.push({
                  type: "thinking_delta",
                  contentIndex,
                  delta: chunk,
                  partial: snapshot(),
                });
              }
              stream.push({
                type: "thinking_end",
                contentIndex,
                content: part.thinking,
                partial: snapshot(),
              });
            }
          }
          for (const call of reply.calls) {
            const contentIndex = message.content.length;
            const toolCall = {
              type: "toolCall" as const,
              id: call.id,
              name: call.name,
              arguments: call.args,
            };
            outputs.set(call.id, { output: call.output, fails: call.fails });
            message.content.push({ ...toolCall, arguments: {} });
            stream.push({ type: "toolcall_start", contentIndex, partial: snapshot() });
            stream.push({
              type: "toolcall_delta",
              contentIndex,
              delta: JSON.stringify(call.args),
              partial: snapshot(),
            });
            message.content[contentIndex] = toolCall;
            stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: snapshot() });
          }
          if (reply.calls.length > 0) {
            message.stopReason = "toolUse";
            stream.push({ type: "done", reason: "toolUse", message });
          } else {
            stream.push({ type: "done", reason: "stop", message });
          }
          stream.end(message);
        })();
      });
      return stream;
    },
  });
  // `CANOPY_CONTRACT_REAL_TOOLS=1`: pi's own tools run (probes of pi's events).
  const replaced = process.env["CANOPY_CONTRACT_REAL_TOOLS"] === "1" ? [] : CONTRACT_TOOLS;
  for (const name of replaced) {
    pi.registerTool({
      name,
      label: `${name} (contract)`,
      description: `The contract suite's ${name}.`,
      parameters: { type: "object", properties: {}, additionalProperties: true },
      execute: async (id) => {
        const scripted = outputs.get(id);
        if (scripted?.fails === true) throw new Error(scripted.output);
        return { content: [{ type: "text", text: scripted?.output ?? "" }], details: {} };
      },
    });
  }
  pi.registerCommand(COMMANDS.quiet, {
    description: "Notes its arguments.",
    handler: async (args) => appendFileSync(join(dir(), "commands"), `${args}\n`),
  });
  pi.registerCommand(COMMANDS.run, {
    description: "Sends its arguments to the model.",
    handler: async (args) => pi.sendUserMessage(args),
  });
  pi.registerCommand(COMMANDS.ask, {
    description: "Asks, then notes the answer.",
    handler: async (_args, ctx) => {
      const answer = await ctx.ui.select("Which?", ["one", "two"]);
      appendFileSync(join(dir(), "commands"), `${answer ?? "none"}\n`);
    },
  });
  pi.registerTool({
    name: BACKGROUND_TOOL,
    label: "Background (contract)",
    description: "Starts a background run.",
    parameters: { type: "object", properties: {}, additionalProperties: true },
    execute: async (_id, params) => {
      startBackground(BackgroundArgs.parse(params));
      return { content: [{ type: "text", text: "started" }], details: {} };
    },
  });
  pi.registerTool({
    name: ASK_TOOL,
    label: "Ask (contract)",
    description: "Opens extension dialogs.",
    parameters: { type: "object", properties: {}, additionalProperties: true },
    execute: async (_id, params, _signal, _onUpdate, ctx) => {
      // No `signal` passed on, as most extensions do: an abort must end the dialogs anyway.
      const answers = await Promise.all(
        AskArgs.parse(params).dialogs.map((dialog) => openDialog(ctx.ui, dialog)),
      );
      const text = JSON.stringify(answers.map((answer) => answer ?? null));
      return { content: [{ type: "text", text }], details: {} };
    },
  });
};

export default extension;
