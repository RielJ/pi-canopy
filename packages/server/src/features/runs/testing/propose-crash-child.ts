// Child process for propose-crash.test.ts (FR-15), started with `node --import tsx`. It boots the
// full server (threads + runs) on `<dir>`, creates a root whose first message makes the model call
// `propose_threads` with three branches, and SIGKILLs itself as soon as the second branch's row is
// published: the call has created two of three branches and has not returned.
//
// argv: <dir> <repoPath>
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import {
  callTools,
  createScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { PROPOSE_CRASH_ARGS } from "./propose-crash-args";
import { bootRunsServer, callApi } from "./runs-server";

const [dir, repoPath] = process.argv.slice(2);
if (dir === undefined || repoPath === undefined) {
  process.stderr.write("usage: propose-crash-child.ts <dir> <repoPath>\n");
  process.exit(2);
}

const provider = createScriptedProvider();
provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, PROPOSE_CRASH_ARGS)));

const booted = await bootRunsServer({ dir, provider: provider.provider });
const projection = booted.threads.projection();
const created = new Set<string>();
projection.subscribe((change) => {
  if (change.kind !== "upsert") return;
  const row = projection.thread(change.threadId)?.doc;
  if (row === undefined || row.parentId === null) return;
  created.add(change.threadId);
  if (created.size === 2) {
    process.stdout.write(`CREATED ${[...created].join(",")}\n`);
    process.kill(process.pid, "SIGKILL");
  }
});

const res = await callApi(booted, "POST", "/roots", {
  requestId: "propose-crash-root",
  title: "Crash root",
  repoPath,
  message: "split this up",
});
if (res.status !== 201) {
  process.stderr.write(`create root failed: ${res.status} ${JSON.stringify(res.json)}\n`);
  process.exit(1);
}
process.stdout.write(`ROOT ${CreateRootResponseSchema.parse(res.json).root.id}\n`);
