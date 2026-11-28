/**
 * `PUT /roots/:id/budget` (tree workflow K10) through the live server's composition: it sets a
 * feature root's budget, lifts a pause when raised above the spend, and refuses other threads.
 */
import { SetTreeBudgetResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";

let dir: string;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-budget-");
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

describe("PUT /roots/:id/budget (K10)", { timeout: 20_000 }, () => {
  it("raises a paused feature root's budget and refuses a non-root", async () => {
    const booted = await bootComposed({ dir, provider: createScriptedProvider() });
    open.push(booted);
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    const branch = await addBranch(booted, rootId, { title: "Node", mode: "discuss" });
    await writeThread(booted, rootId, (row) => {
      row.featureOf = "driver";
      row.featureBranch = "canopy/feat-x";
      row.budget = { usd: 10, spentUsd: 11, overAt: 1 };
    });

    const res = await callApi(booted, "PUT", `/roots/${rootId}/budget`, {
      requestId: nextRequestId(),
      usd: 25,
    });
    expect(res.status).toBe(200);
    expect(SetTreeBudgetResponseSchema.parse(res.json).budget).toEqual({ usd: 25, spentUsd: 11 });
    expect(threadOf(booted, rootId).doc.budget).toEqual({ usd: 25, spentUsd: 11 });

    const refused = await callApi(booted, "PUT", `/roots/${branch}/budget`, {
      requestId: nextRequestId(),
      usd: 25,
    });
    expect(refused.status).toBe(404);
    const invalid = await callApi(booted, "PUT", `/roots/${rootId}/budget`, {
      requestId: nextRequestId(),
      usd: 0,
    });
    expect(invalid.status).toBe(400);
  });
});
