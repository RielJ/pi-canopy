/**
 * `POST /threads/:id/resolve-integration` (FR-M2 "I resolved it") through the live server's
 * composition: 404 with no open conflict, 409 naming the unmerged file, 200 once the merge is
 * committed, after which the node reads Done.
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CANOPY_NOTICE_KIND,
  CanopyNoticeDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import { ApiErrorSchema, ResolveIntegrationResponseSchema } from "@pi-canopy/shared/api/endpoints";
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
      row.featureOf = "driver";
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
    // F42, F55: the files come as data; the message does not list them again.
    expect(ApiErrorSchema.parse(unmerged.json)).toEqual({
      error: {
        code: "conflict",
        message: `Still unmerged in ${integrationPath({ dataDir: join(dir, "data"), rootId, featureBranch: FEATURE })}.`,
        details: { files: ["shared.txt"] },
      },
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

  // F11: the open merge in the integration worktree carries the conflict across a restart.
  it("after a restart the node still needs you, with one notice, and I resolved it works", async () => {
    const first = await bootComposed({ dir, provider });
    open.push(first);
    const project = await addProject(first, dir);
    const rootId = await createRoot(first, project);
    await writeThread(first, rootId, (row) => {
      row.featureOf = "driver";
      row.featureBranch = FEATURE;
    });
    const a = await addBranch(first, rootId, { title: "A", mode: "build" });
    const b = await addBranch(first, rootId, { title: "B", mode: "build" });
    await build(first, a, "shared.txt", "one\n");
    await build(first, b, "shared.txt", "two\n");
    for (const node of [a, b]) {
      await writeThread(first, node, (row) => {
        row.lifecycle = "completed";
      });
      await vi.waitFor(
        async () => {
          await first.featureMerge.idle();
          expect(first.threads.projection().status(node)?.kind).not.toBe("building");
        },
        { timeout: 10_000 },
      );
    }
    await vi.waitFor(
      async () => {
        await first.featureMerge.idle();
        expect(first.threads.projection().status(b)).toEqual({
          kind: "needs_you",
          cause: "merge_conflict",
        });
      },
      { timeout: 10_000 },
    );
    expect(await conflictNotices(first, b)).toHaveLength(1);
    await first.server.close();
    open.splice(open.indexOf(first), 1);

    const second = await bootComposed({ dir, provider });
    open.push(second);
    await vi.waitFor(
      async () => {
        await second.featureMerge.idle();
        expect(second.threads.projection().status(b)).toEqual({
          kind: "needs_you",
          cause: "merge_conflict",
        });
      },
      { timeout: 10_000 },
    );
    expect(second.featureMerge.integrationConflict(b)?.files).toEqual(["shared.txt"]);
    expect(await conflictNotices(second, b)).toHaveLength(1);
    expect((await resolve(second, b)).status).toBe(409);

    const path = integrationPath({ dataDir: join(dir, "data"), rootId, featureBranch: FEATURE });
    project.repo.git("-C", path, "checkout", "--theirs", "shared.txt");
    project.repo.git("-C", path, "add", "shared.txt");
    expect((await resolve(second, b)).status).toBe(200);
    expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("two");
    expect(second.threads.projection().status(b)).toEqual({ kind: "done" });
  });
});

async function conflictNotices(booted: ComposedServer, threadId: string): Promise<unknown[]> {
  const conversation = await booted.server.harness.conversation(
    threadOf(booted, threadId).conversationId,
    BACKGROUND_CONTEXT,
  );
  const list = await conversation!.entries(
    { order: "ascending" },
    500,
    undefined,
    BACKGROUND_CONTEXT,
  );
  return list.items
    .filter((e) => e.kind === CANOPY_NOTICE_KIND)
    .map((e) => CanopyNoticeDataSchema.parse(e.data))
    .filter((data) => data.cause === "merge_conflict");
}
