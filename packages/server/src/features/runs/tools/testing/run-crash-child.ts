// Child process for run-crash.test.ts, started with tsx so it runs the real `run` tool. It opens
// the SQLite file and starts a run whose first answer calls `run` with the configured "wait"
// command. That command appends its pid to a log and sleeps; the parent SIGKILLs this process
// once the log has a line, so the harness dies mid-tool-call with no clean shutdown.
//
// argv: <dataDir> <repoPath> <commit> <logPath>
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension } from "@earendil-works/pi-durable";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  callTools,
  createScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { isCommitSha } from "../git-tree";
import { createDiscussTools } from "../discuss-tools";
import { createScratchWorktrees } from "../scratch";
import { waitArgv } from "./run-crash-shared";

const [dataDir, repoPath, commit, logPath] = process.argv.slice(2);
if (
  dataDir === undefined ||
  repoPath === undefined ||
  logPath === undefined ||
  commit === undefined ||
  !isCommitSha(commit)
) {
  process.stderr.write("usage: run-crash-child.ts <dataDir> <repoPath> <commit> <logPath>\n");
  process.exit(2);
}

const ctx = BACKGROUND_CONTEXT;
const provider = createScriptedProvider();
provider.enqueue(callTools(toolCall("run", { argv: waitArgv(logPath) }, "call-1")));
const tools = createDiscussTools({
  resolveTarget: async () => ({
    repoPath,
    commit,
    rootId: "root-1",
    threadId: "thread-1",
    allowlist: { commands: [{ name: "wait", argv: waitArgv(logPath), extraArgs: "none" }] },
  }),
  worktrees: createScratchWorktrees({ dataDir }),
});
const registry = createRegistry();
registry.install(defineExtension({ name: "discuss-test", tools }));
const { harness } = await openSqliteHarness({
  path: join(dataDir, "harness.sqlite"),
  options: { models: provider.models, registry },
  context: ctx,
});
harness.resume();
const root = await harness.root(ctx, { agent: { model: provider.model } });
await root.submit({ type: "input", content: "wait", requestId: "crash-1" }, ctx);
process.stdout.write("SUBMITTED\n");
