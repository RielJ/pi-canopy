/**
 * `POST /threads/:id/resolve-integration` (FR-M2 "I resolved it") through the live server's
 * composition: 404 with no open conflict, 409 naming the unmerged file, 200 once the merge is
 * committed, after which the node reads Done.
 */
import { join } from "node:path";
import { ResolveIntegrationResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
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
import { integrationPath } from "./feature-git";

const FEATURE = "canopy/feat-login";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-resolve-integration-");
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

const resolve = (booted: ComposedServer, nodeId: string) =>
  callApi(booted, "POST", `/threads/${nodeId}/resolve-integration`, {
    requestId: nextRequestId(),
  });

describe("POST /threads/:id/resolve-integration (FR-M2)", { timeout: 30_000 }, () => {
  it("answers 404, then 409 naming the file, then 200 and the node shows Done", async () => {
    const booted = await bootComposed({ dir, provider });
    open.push(booted);
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    await writeThread(booted, rootId, (row) => {
      row.featureBranch = FEATURE;
    });
    const first = await addBranch(booted, rootId, { title: "Node", mode: "build" });
    const second = await addBranch(booted, rootId, { title: "Second", mode: "build" });
    await build(booted, first, "shared.txt", "one\n");
    await build(booted, second, "shared.txt", "two\n");

    expect((await resolve(booted, first)).status).toBe(404);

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
    await writeThread(booted, second, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(
      async () => {
        await booted.featureMerge.idle();
        expect(booted.threads.projection().status(second)).toEqual({
          kind: "needs_you",
          cause: "merge_conflict",
        });
      },
      { timeout: 10_000 },
    );

    const unmerged = await resolve(booted, second);
    expect(unmerged.status).toBe(409);
    expect(unmerged.json).toMatchObject({
      error: { code: "conflict", message: expect.stringContaining("shared.txt") },
    });

    const path = integrationPath({
      dataDir: join(dir, "data"),
      rootId,
      featureBranch: FEATURE,
    });
    project.repo.git("-C", path, "checkout", "--theirs", "shared.txt");
    project.repo.git("-C", path, "add", "shared.txt");
    const resolved = await resolve(booted, second);
    expect(resolved.status).toBe(200);
    const { sha } = ResolveIntegrationResponseSchema.parse(resolved.json);
    expect(project.repo.git("rev-parse", FEATURE)).toBe(sha);
    expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("two");
    expect(booted.threads.projection().status(second)).toEqual({ kind: "done" });
    expect((await resolve(booted, second)).status).toBe(404);
  });
});
