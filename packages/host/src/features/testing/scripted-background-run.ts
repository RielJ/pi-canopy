/**
 * A scripted stand-in for superpowers' `plan_multi`, for tests and the `bg-run` journey: it
 * writes a run dir in superpowers' layout (`run.json`, each member's prompt, session and output
 * files) and starts one `pi --mode json` child per member, so the host counts them as the
 * session's children (SP17) and the server lists the run (option1-rewrite.md S42b).
 *
 * The children are not pi: a short node script named `pi` writes a member's session the way pi
 * does (a header, the prompt, a tool call, then the plan), then its output, then exits. The tool
 * marks each member done in `run.json` as its child exits, and the run delivered once all have.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const BACKGROUND_TASK = "Split the host rewrite into slices";

/** Each member and how long its child runs. */
export const BACKGROUND_MEMBERS = [
  { key: "A", model: "scripted/planner-a", runMs: 4_000 },
  { key: "B", model: "scripted/planner-b", runMs: 9_000 },
] as const;

/** The plan a member writes as its last message and output. */
export function memberPlan(key: string): string {
  return `## Plan ${key}\n\n1. Track children in the host.\n2. Keep runs on the server.\n`;
}

/** The fake `pi`: argv is `--mode json --session <file> --key <key> --run-ms <ms>`. */
const FAKE_PI = String.raw`
const fs = require("fs");
const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];
const file = arg("--session");
const key = arg("--key");
const runMs = Number(arg("--run-ms"));
const now = () => new Date().toISOString();
const line = (value) => fs.appendFileSync(file, JSON.stringify(value) + "\n");
// pi chains each entry to the one before it; readers walk that chain back from the newest entry.
let parentId = null;
const message = (id, msg) => {
  line({ type: "message", id, parentId, timestamp: now(), message: { timestamp: Date.now(), ...msg,
    ...(msg.role === "assistant" ? { usage: { input: 1200, output: 300, cost: { total: 0.02 } } } : {}) } });
  parentId = id;
};
line({ type: "session", version: 3, id: "member-" + key, cwd: process.cwd(), timestamp: now() });
message("u1", { role: "user", content: [{ type: "text", text: fs.readFileSync(arg("--prompt"), "utf8") }] });
setTimeout(() => {
  const path = "packages/host/src/features/sessions/session-registry.ts";
  message("a1", { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path } }] });
  message("r1", { role: "toolResult", toolCallId: "c1", toolName: "read", isError: false,
    content: [{ type: "text", text: "export class SessionRegistry {}" }] });
}, Math.min(1000, runMs / 3));
setTimeout(() => {
  const plan = arg("--plan");
  message("a2", { role: "assistant", content: [{ type: "text", text: plan }] });
  fs.writeFileSync(arg("--output"), plan);
  process.exit(0);
}, runMs);
`;

type Member = {
  key: string;
  label: string;
  model: string;
  sessionFile: string;
  promptFile: string;
  outputFile: string;
  status: "running" | "done" | "error";
};

function updateRun(dir: string, change: (run: { members: Member[] }) => void): void {
  const file = join(dir, "run.json");
  const run = JSON.parse(readFileSync(file, "utf8")) as { members: Member[] };
  change(run);
  writeFileSync(file, JSON.stringify(run, null, 2));
}

/** Starts the run; returns its id and dir. `runMs` overrides each member's run time. */
export function startScriptedRun({
  task,
  root = tmpdir(),
  runMs: shortened,
}: {
  task: string;
  root?: string;
  runMs?: number;
}): { runId: string; dir: string } {
  const runId = `plan-${randomUUID().slice(0, 8)}`;
  const dir = join(root, "canopy-scripted-runs", runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pi"), FAKE_PI);
  const members: Member[] = BACKGROUND_MEMBERS.map((member) => ({
    key: member.key,
    label: `Plan ${member.key}`,
    model: member.model,
    sessionFile: join(dir, `${member.key}.session.jsonl`),
    promptFile: join(dir, `${member.key}.prompt.md`),
    outputFile: join(dir, `${member.key}.output.md`),
    status: "running",
  }));
  for (const member of members)
    writeFileSync(member.promptFile, `You are planner ${member.key}. ${task}`);
  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify(
      { id: runId, kind: "plan", task, createdAt: new Date().toISOString(), members },
      null,
      2,
    ),
  );
  for (const [index, member] of members.entries()) {
    const runMs = shortened ?? BACKGROUND_MEMBERS[index]?.runMs ?? 4_000;
    const child = spawn(
      process.execPath,
      [
        join(dir, "pi"),
        "--mode",
        "json",
        "--session",
        member.sessionFile,
        "--key",
        member.key,
        "--run-ms",
        String(runMs),
        "--prompt",
        member.promptFile,
        "--output",
        member.outputFile,
        "--plan",
        memberPlan(member.key),
      ],
      { stdio: "ignore", cwd: dir },
    );
    child.once("exit", (code) => {
      updateRun(dir, (run) => {
        const found = run.members.find((m) => m.key === member.key);
        if (found !== undefined) found.status = code === 0 ? "done" : "error";
        if (run.members.every((m) => m.status !== "running"))
          Object.assign(run, { deliveredAt: new Date().toISOString() });
      });
    });
  }
  return { runId, dir };
}

/** The `plan_multi` tool: starts a scripted run and returns at once, as superpowers does. */
export const registerScriptedPlanMulti: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "plan_multi",
    label: "Plan (scripted)",
    description: "Start two scripted planners in the background.",
    parameters: Type.Object({ task: Type.String() }),
    execute: async (_id, params) => {
      const { runId } = startScriptedRun({ task: params.task });
      return {
        content: [
          {
            type: "text",
            text: `Started run ${runId} with ${BACKGROUND_MEMBERS.length} planners in the background.`,
          },
        ],
        // superpowers' details: the web anchors the run's card to this call by it.
        details: { run: runId },
      };
    },
  });
};
