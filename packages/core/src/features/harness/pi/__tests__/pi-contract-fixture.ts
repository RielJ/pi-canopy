/**
 * The contract fixture for the pi adapter over real pi hosts (CP5a slice C). The model is
 * `contract-extension.ts`: the fixture turns the suite's scripted turns into replies it plays.
 * A test file that uses it calls `disposePiFixtures` in `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReleaseChoice } from "@pi-canopy/host/protocol/release";
import type { ContractFixture, ScriptedTurn } from "../../port/contract-fixture";
import { PiHarness } from "../pi-harness";
import {
  ASK_TOOL,
  BACKGROUND_TOOL,
  CONTRACT_MODEL,
  CONTRACT_PROVIDER,
  type ScriptedReply,
} from "./contract-extension";

const EXTENSION = fileURLToPath(new URL("./contract-extension.ts", import.meta.url));
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const harnesses: PiHarness[] = [];
const roots: string[] = [];

/** Stops every host the fixtures started and removes their dirs. */
export async function disposePiFixtures(): Promise<void> {
  for (const harness of harnesses.splice(0)) {
    // A harness stops only the hosts it knows. One made by `restart` that no call reached yet has
    // not taken back the hosts its predecessor left running, so make it look first.
    await harness.hosts().catch(() => {});
    await harness.shutdown().catch(() => {});
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

/** A scripted turn as the replies pi's model plays: each tool call ends a reply. */
export function repliesOf(turn: ScriptedTurn): ScriptedReply[] {
  const replies: ScriptedReply[] = [];
  let isNextHeld = false;
  let current: ScriptedReply = { blocks: [], calls: [] };
  const flush = () => {
    replies.push(current);
    current = { blocks: [], calls: [] };
  };
  for (const step of turn.steps) {
    if (step.kind === "text" || step.kind === "thinking" || step.kind === "hold") {
      if (current.calls.length > 0) flush();
      current.blocks.push(
        step.kind === "hold" ? { type: "hold" } : { type: step.kind, text: step.text },
      );
    } else if (step.kind === "background") {
      current.calls.push({
        id: `call-${randomUUID().slice(0, 8)}`,
        name: BACKGROUND_TOOL,
        args: { runId: step.runId, runKind: step.runKind, label: step.label },
        output: "",
        fails: false,
      });
    } else if (step.kind === "ask") {
      current.calls.push({
        id: `call-${randomUUID().slice(0, 8)}`,
        name: ASK_TOOL,
        args: { dialogs: [{ kind: "select", title: step.question, options: [...step.options] }] },
        output: "",
        fails: false,
      });
    } else if (step.kind === "toolCall") {
      // pi runs no call of a reply before all its approvals are answered.
      if (isNextHeld && current.calls.length > 0) flush();
      current.calls.push({
        id: `call-${randomUUID().slice(0, 8)}`,
        name: step.name,
        // The guard asks about a path outside the session's folder.
        args: isNextHeld ? { ...step.args, path: "../outside.txt" } : step.args,
        output: step.output,
        fails: step.fails === true,
      });
      isNextHeld = false;
    } else {
      isNextHeld = true;
    }
  }
  flush();
  if ((replies.at(-1)?.calls.length ?? 0) > 0) replies.push({ blocks: [], calls: [] });
  const { usage } = turn;
  if (usage === null) return replies;
  // pi sums a run's replies; the last carries the turn's usage, the others zero.
  return replies.map((reply, index) => ({
    ...reply,
    model: usage.model,
    usage:
      index === replies.length - 1
        ? usage
        : {
            input: 0,
            output: 0,
            cacheRead: usage.cacheRead === null ? null : 0,
            cacheWrite: usage.cacheWrite === null ? null : 0,
          },
  }));
}

/** A scripted pi agent dir under a short root (host socket paths stay under 104 bytes). */
export function piContractFixture(options?: {
  /** pi's own `read`, `edit`, `grep` and `bash` run instead of the scripted ones. */
  readonly realTools?: boolean;
  /** A second canopy on the same pi agent dir, script and `cwd`, with a data folder of its own. */
  readonly sharing?: { readonly root: string };
  /**
   * The hosts' home folder is `root`. The guard counts no folder that holds the home folder as a
   * temp folder, so a path next to `cwd` is outside the session's folder like any other.
   */
  readonly homeInTemp?: boolean;
  /** The pi release the hosts run on, from a snapshot of it. Default: the bundled SDK. */
  readonly release?: ReleaseChoice;
}): ContractFixture & { readonly root: string } {
  const root = options?.sharing?.root ?? mkdtempSync(join(tmpdir(), "pc-"));
  const dataDir = join(root, options?.sharing === undefined ? "data" : "data2");
  roots.push(root);
  const agentDir = join(root, "agent");
  const scriptDir = join(root, "script");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "contract.ts"),
    `export { default } from ${JSON.stringify(EXTENSION)};\n`,
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: CONTRACT_PROVIDER,
      defaultModel: CONTRACT_MODEL,
      // A scripted session is tiny; pi's default would find nothing old enough to compact.
      compaction: { keepRecentTokens: 1 },
    }),
  );
  const cwd = join(root, "repo");
  mkdirSync(cwd, { recursive: true });
  const create = () => {
    const harness = new PiHarness({
      dataDir,
      logsDir: join(root, "logs"),
      protectedPaths: [join(root, "config"), dataDir],
      log: silent,
      agentDir,
      env: {
        PATH: process.env["PATH"],
        HOME: options?.homeInTemp === true ? root : process.env["HOME"],
        TMPDIR: tmpdir(),
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        CANOPY_CONTRACT_DIR: scriptDir,
        ...(options?.realTools === true ? { CANOPY_CONTRACT_REAL_TOOLS: "1" } : {}),
      },
      resolveRelease: () =>
        options?.release ?? {
          source: "bundled",
          version: "1.10.0",
          reason: "no-install",
          note: "",
        },
    });
    harnesses.push(harness);
    return harness;
  };
  let current = create();
  const script = (turns: readonly ScriptedTurn[]) => {
    const lines = turns.flatMap(repliesOf).map((reply) => `${JSON.stringify(reply)}\n`);
    appendFileSync(join(scriptDir, "replies.jsonl"), lines.join(""));
  };
  return {
    root,
    get harness() {
      return current;
    },
    script,
    holdCompaction() {
      // pi asks the model for the summary, so the held reply is the compaction.
      script([{ steps: [{ kind: "hold" }, { kind: "text", text: "the summary" }], usage: null }]);
    },
    release() {
      appendFileSync(join(scriptDir, "release"), "r\n");
    },
    finishBackground({ runId }) {
      writeFileSync(join(scriptDir, "runs", runId, "finish"), "");
    },
    async restart() {
      current.detach();
      current = create();
      return current;
    },
    saveOutside(message) {
      const id = randomUUID();
      // pi's own folder for `cwd`, where `pi` in a terminal saves.
      const folder = `--${cwd.replace(/^\//, "").replaceAll("/", "-")}--`;
      const dir = join(agentDir, "sessions", folder);
      mkdirSync(dir, { recursive: true });
      const at = Date.now();
      const timestamp = new Date(at).toISOString();
      const text = (value: string) => [{ type: "text", text: value }];
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost };
      const reply = {
        role: "assistant",
        content: text("saved reply"),
        api: "openai-completions",
        provider: CONTRACT_PROVIDER,
        model: CONTRACT_MODEL,
        usage,
        stopReason: "stop",
        timestamp: at,
      };
      const lines = [
        { type: "session", version: 3, id, timestamp, cwd },
        {
          type: "message",
          id: "00000001",
          parentId: null,
          timestamp,
          message: { role: "user", content: text(message), timestamp: at },
        },
        { type: "message", id: "00000002", parentId: "00000001", timestamp, message: reply },
      ];
      const name = `${timestamp.replaceAll(/[:.]/g, "-")}_${id}.jsonl`;
      writeFileSync(join(dir, name), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
      return name;
    },
    cwd,
    model: { provider: CONTRACT_PROVIDER, id: CONTRACT_MODEL },
    thinkingLevel: "low",
  };
}
