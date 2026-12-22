/** `switchesAt`: the switches of a session, found by the folder it works in. */
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openStore, type Store } from "@/features/store/store";
import { createWorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createSettingsStore, type SettingsStore } from "../settings-store";

let dir: string;
let store: Store;
let settings: SettingsStore;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-switches-at-");
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  settings = createSettingsStore({ store, defaultHarness: "pi" });
  settings.putGlobalSettings({
    ...settings.globalSettings(),
    skills: { tdd: "auto", design: "off" },
    extensions: { "global:a": false, "global:b": false },
  });
  const at = { createdAt: 1, lastUsedAt: 1 };
  settings.insertProject({ id: "p1", path: "/app", name: "app", baseBranch: "main", ...at });
  const own = settings.projectSettings("p1");
  if (own === undefined) throw new Error("no project");
  settings.putProjectSettings({
    id: "p1",
    settings: { ...own, skills: { tdd: "manual" }, extensions: { "global:a": true } },
  });
});

afterEach(async () => {
  store.close();
  await removeDir(dir);
});

const PROJECT = {
  skills: { tdd: "manual", design: "off" },
  extensions: { "global:a": true, "global:b": false },
};

it("puts the project's switches over the global ones", () => {
  expect(settings.switchesAt("/app")).toEqual(PROJECT);
});

it("finds the project of a worktree", () => {
  createWorktreeRecords({ store }).activate({
    threadId: "t1",
    kind: "build",
    treeId: "tree1",
    path: "/data/worktrees/tree1/x",
    repoPath: "/app",
    branch: "pi-canopy/x",
    baseSha: "abc",
    at: 1,
  });
  expect(settings.switchesAt("/data/worktrees/tree1/x")).toEqual(PROJECT);
});

it("has the global switches in any other folder", () => {
  expect(settings.switchesAt("/elsewhere")).toEqual({
    skills: { tdd: "auto", design: "off" },
    extensions: { "global:a": false, "global:b": false },
  });
});
