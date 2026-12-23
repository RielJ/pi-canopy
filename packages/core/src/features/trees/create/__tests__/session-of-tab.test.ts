/** Terminal tabs become sessions when the server starts, and an old tab link finds its session. */
import { join } from "node:path";
import { SessionOfTabResponseSchema } from "@pi-canopy/shared/tree/saved-sessions";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openStore } from "@/features/store/store";
import { bootTasks, type TasksTestServer } from "@/features/tasks/testing";
import { createTabRows } from "@/features/terminal/tab-rows";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";

let dir: string;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tab-link-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});
afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

/** Closes the server, adds the tabs to its database as an older version left them, and boots it. */
async function restartWithTabs(tabs: Record<string, string>): Promise<void> {
  const { repoPath, projectId, fake, server } = app;
  await server.close();
  const store = await openStore({ path: join(dir, "data", "canopy.sqlite") });
  for (const [id, savedId] of Object.entries(tabs)) {
    createTabRows({ store }).insert({
      id,
      requestId: `req-${id}`,
      projectId,
      cwd: repoPath,
      sessionFile: join("/pi/sessions", savedId),
      resumed: false,
      title: `Tab ${id}`,
      model: undefined,
      thinking: undefined,
      createdAt: 100,
      lastActiveAt: 200,
    });
  }
  store.close();
  app = await bootTasks({ dir, repoPath, fake: { store: fake.store } });
}
const sessionOf = (tabId: string) => app.call("GET", `/terminal/${tabId}/session`);

it("finds the session of each tab, also of two tabs on one saved session", async () => {
  const shared = app.fake.saveOutside({ cwd: app.repoPath, message: "one" });
  await restartWithTabs({ first: shared, second: shared });
  const answers = await Promise.all(["first", "second"].map(sessionOf));
  const [first, second] = answers.map(({ json }) => SessionOfTabResponseSchema.parse(json));
  expect(first).toEqual(second);
  expect(app.trees.parts().records.getThread(first?.threadId ?? "")?.treeId).toBe(first?.treeId);
});

it("answers 404 for an unknown tab and one whose session is not there", async () => {
  await restartWithTabs({ lost: "not-there" });
  expect((await sessionOf("lost")).status).toBe(404);
  expect((await sessionOf("never")).status).toBe(404);
});
