/** The folders a project's agents may read without asking, saved in its settings. */
import { join } from "node:path";
import { MAX_READ_FOLDERS } from "@pi-canopy/shared/settings/project-settings";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createAllowedReads } from "../allowed-reads";
import { bootProjects, type ProjectsTestServer } from "../testing";

let dir: string;
let repoPath: string;
let app: ProjectsTestServer;
let projectId: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-allowed-reads-");
  repoPath = (await createTempRepo(join(dir, "work", "app"))).path;
  app = await bootProjects({ dir });
  const added = await app.call("POST", "/projects", { requestId: "req-1", path: repoPath });
  projectId = ProjectResponseSchema.parse(added.json).project.id;
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const reads = () => createAllowedReads({ settings: () => app.settings.settings() });
const saved = () => app.settings.settings().projectSettings(projectId)?.readFolders;

it("covers what is inside an allowed folder, and nothing beside it", () => {
  expect(reads().covers(repoPath, ["/docs"])).toBe(false);
  expect(reads().allow(repoPath, ["/docs"])).toBe(true);
  expect(reads().covers(repoPath, ["/docs", "/docs/api"])).toBe(true);
  expect(reads().covers(repoPath, ["/docs", "/docs-old"])).toBe(false);
  expect(reads().covers(repoPath, [])).toBe(false);
});

it("keeps one entry for a folder and the ones inside it", () => {
  reads().allow(repoPath, ["/docs/api", "/notes"]);
  reads().allow(repoPath, ["/docs"]);
  reads().allow(repoPath, ["/docs/guide"]);
  expect(saved()).toEqual(["/notes", "/docs"]);
});

it("saves nothing for an unknown project or past the limit", () => {
  expect(reads().allow("/nowhere", ["/docs"])).toBe(false);
  const many = Array.from({ length: MAX_READ_FOLDERS + 1 }, (_, index) => `/docs-${index}`);
  expect(reads().allow(repoPath, many)).toBe(false);
  expect(saved()).toEqual([]);
});
