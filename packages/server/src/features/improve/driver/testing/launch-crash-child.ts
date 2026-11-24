// Child process for launch-crash.test.ts (FR-I5, AC-I2), started with `node --import tsx`. It
// boots the driver test server on `<dir>`, starts a driver, has it propose a plan, approves it,
// and SIGKILLs itself as soon as the driver's `launch_plan` has launched the plan: the launch has
// committed and the tool call has not returned.
//
// argv: <dir>
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { callApi } from "@/features/runs/testing/runs-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  launchCall,
  PROPOSAL,
  startDriver,
} from "./driver-server";

const ctx = BACKGROUND_CONTEXT;
const [dir] = process.argv.slice(2);
if (dir === undefined) {
  process.stderr.write("usage: launch-crash-child.ts <dir>\n");
  process.exit(2);
}

const provider = createScriptedProvider();
const booted: DriverServer = await bootDriverServer({
  dir,
  provider: provider.provider,
  afterLaunch: (input, result) => {
    if (result.kind !== "ok" || result.plan.state !== "launched") return;
    process.stdout.write(`LAUNCHED ${input.planId} ${JSON.stringify(result.plan.launched)}\n`);
    process.kill(process.pid, "SIGKILL");
  },
});

async function send(threadId: string, requestId: string, text: string) {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, { requestId, text });
  if (res.status >= 300) throw new Error(`send failed: ${res.status} ${JSON.stringify(res.json)}`);
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

provider.enqueue(answer("noted"));
const started = await startDriver(booted, dir);
process.stdout.write(`DRIVER ${started.threadId}\n`);
const conversation = await conversationOf(booted, started.threadId);
while (provider.pending() > 0) await sleep(20);
await conversation.waitForIdle(ctx);

provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, PROPOSAL)), answer("approve?"));
await send(started.threadId, "m-1", "split it up");

// The launch kills this process before the tool returns.
provider.enqueue(() => launchCall(booted));
await send(started.threadId, "m-2", "go ahead");
process.stderr.write("launch_plan returned without the crash\n");
process.exit(1);
