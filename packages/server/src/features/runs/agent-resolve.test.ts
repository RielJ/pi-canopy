/**
 * `POST /threads/:id/agent-resolve-integration` (FR-M2 "Let agent resolve") through the live
 * server's composition, with two nodes that conflict on one file and the scripted provider.
 */
import { join } from "node:path";
import { AgentResolveIntegrationResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationPath } from "@/features/feature-roots/merge/feature-git";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  threadOf,
  writeThread,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { agentResolvePrompt } from "./agent-resolve";

const FEATURE = "canopy/feat-login";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-agent-resolve-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

/** One build run that writes and commits `file` on the node's branch (FR-25). */
async function build(booted: ComposedServer, threadId: string, file: string, content: string) {
  const commit = `git add ${file} && git -c user.name=Agent -c user.email=agent@example.com commit --no-gpg-sign -q -m 'Add ${file}'`;
  provider.enqueue(
    callTools(toolCall("write", { path: file, content })),
    callTools(toolCall("bash", { command: commit })),
    answer("done"),
  );
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text: `write ${file}`,
    mode: "build",
  });
  expect(res.status).toBe(202);
  await vi.waitFor(() => expect(threadOf(booted, threadId).doc.build?.headSha).toBeDefined(), {
    timeout: 10_000,
  });
}

const agentResolve = (booted: ComposedServer, nodeId: string, requestId = nextRequestId()) =>
  callApi(booted, "POST", `/threads/${nodeId}/agent-resolve-integration`, { requestId });

/** Two build nodes of a feature root that both write `shared.txt`; the second conflicts. */
async function conflictingNodes(booted: ComposedServer) {
  const project = await addProject(booted, dir);
  const rootId = await createRoot(booted, project);
  await writeThread(booted, rootId, (row) => {
    row.featureOf = "driver";
    row.featureBranch = FEATURE;
  });
  const first = await addBranch(booted, rootId, { title: "Node", mode: "build" });
  const second = await addBranch(booted, rootId, { title: "Second", mode: "build" });
  await build(booted, first, "shared.txt", "one\n");
  await build(booted, second, "shared.txt", "two\n");
  await writeThread(booted, first, (row) => {
    row.lifecycle = "completed";
  });
  await vi.waitFor(
    async () => {
      await booted.featureMerge.idle();
      expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("one");
    },
    { timeout: 10_000 },
  );
  return { project, rootId, first, second };
}

async function markDone(booted: ComposedServer, nodeId: string) {
  await writeThread(booted, nodeId, (row) => {
    row.lifecycle = "completed";
  });
  await vi.waitFor(
    async () => {
      await booted.featureMerge.idle();
      expect(booted.threads.projection().status(nodeId)).toEqual({
        kind: "needs_you",
        cause: "merge_conflict",
      });
    },
    { timeout: 10_000 },
  );
}

/** The text of every tool result the provider saw, oldest first. */
function toolResults(): string[] {
  const last = provider.requests.at(-1);
  return (last?.messages ?? []).flatMap((message) =>
    message.role === "toolResult"
      ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
      : [],
  );
}

describe("POST /threads/:id/agent-resolve-integration (FR-M2)", { timeout: 40_000 }, () => {
  it("runs an agent in the integration worktree, then the node is merged and Done", async () => {
    const booted = await bootComposed({ dir, provider });
    open.push(booted);
    const { project, rootId, second } = await conflictingNodes(booted);

    expect((await agentResolve(booted, second)).status).toBe(404);
    await markDone(booted, second);

    const path = integrationPath({ dataDir: join(dir, "data"), rootId, featureBranch: FEATURE });
    const nodeWorktree = threadOf(booted, second).doc.build?.worktree;
    expect(nodeWorktree).toBeDefined();
    provider.enqueue(
      // Tree-roles FR-S1: the node's own worktree sits in the data dir, so it is refused outright.
      callTools(toolCall("write", { path: join(nodeWorktree ?? "", "x.txt"), content: "x" })),
      // The guard: elsewhere outside the integration worktree waits for approval, and the user
      // denies it.
      callTools(toolCall("write", { path: join(dir, "elsewhere", "x.txt"), content: "x" })),
      // Inside it (a relative path resolves against the run's cwd, the integration worktree).
      callTools(toolCall("write", { path: "shared.txt", content: "one\ntwo\n" })),
      callTools(toolCall("bash", { command: "git add shared.txt" })),
      answer("resolved"),
    );
    const before = provider.requests.length;
    const requestId = nextRequestId();
    const started = await agentResolve(booted, second, requestId);
    expect(started.status).toBe(200);
    expect(AgentResolveIntegrationResponseSchema.parse(started.json)).toEqual({ threadId: second });
    // The same request id again starts nothing.
    const again = await agentResolve(booted, second, requestId);
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ threadId: second });

    await vi.waitFor(
      () => expect(booted.threads.projection().runtime(second).approvals).toHaveLength(1),
      { timeout: 10_000 },
    );
    const parked = booted.threads.projection().runtime(second).approvals[0];
    expect(parked?.reason).toContain(`outside the worktree ${path}`);
    expect(toolResults().join("\n")).toContain("protected path");
    const denied = await callApi(booted, "POST", `/threads/${second}/approvals`, {
      requestId: nextRequestId(),
      taskId: parked?.taskId,
      approve: false,
    });
    expect(denied.status).toBe(202);

    await vi.waitFor(
      () => expect(booted.threads.projection().status(second)).toEqual({ kind: "done" }),
      { timeout: 15_000 },
    );
    expect(provider.requests.length - before).toBe(5);
    expect(provider.pending()).toBe(0);
    const prompt = agentResolvePrompt({
      path,
      files: ["shared.txt"],
      nodeBranch: threadOf(booted, second).doc.build?.branch ?? "",
      featureBranch: FEATURE,
    });
    const userTexts = (provider.requests[before]?.messages ?? []).flatMap((message) =>
      message.role !== "user"
        ? []
        : typeof message.content === "string"
          ? [message.content]
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    );
    expect(userTexts).toContain(prompt);
    // The resolve run's two write results (`git add` prints nothing); the build run's came before.
    const [outside, inside] = toolResults().slice(-2);
    expect(outside).toContain("denied this call");
    expect(inside).toBe("Successfully wrote to shared.txt");
    expect(project.repo.git("show", `${FEATURE}:shared.txt`)).toBe("one\ntwo");
    expect(project.repo.git("log", "-1", "--format=%P", FEATURE).split(" ")).toHaveLength(2);
    // The resolve is closed: no conflict left, so a new request answers 404.
    expect((await agentResolve(booted, second)).status).toBe(404);
  });

  it("leaves the node Needs you when the agent stops with files unmerged", async () => {
    const booted = await bootComposed({ dir, provider });
    open.push(booted);
    const { second } = await conflictingNodes(booted);
    await markDone(booted, second);

    provider.enqueue(answer("I could not resolve it"));
    const before = provider.requests.length;
    expect((await agentResolve(booted, second)).status).toBe(200);
    await vi.waitFor(() => expect(provider.requests.length - before).toBe(1), { timeout: 10_000 });
    // Once the run's end retires the marker, a new resolve may start; until then it answers 409.
    provider.enqueue(answer("still no"));
    await vi.waitFor(async () => expect((await agentResolve(booted, second)).status).toBe(200), {
      timeout: 10_000,
    });
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    expect(booted.threads.projection().status(second)).toMatchObject({ kind: "needs_you" });
  });
});
