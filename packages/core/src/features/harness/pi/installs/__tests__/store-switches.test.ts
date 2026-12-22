/** The install switches over the real settings store. */
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSettingsStore, type SettingsStore } from "@/features/settings/settings-store";
import { openStore, type Store } from "@/features/store/store";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { settingsSwitches } from "../settings-switches";
import { storeSwitches } from "../store-switches";

let dir: string;
let store: Store;
let settings: SettingsStore;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-switches-");
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  settings = createSettingsStore({ store, defaultHarness: "pi" });
});

afterEach(async () => {
  store.close();
  await removeDir(dir);
});

it("reads and writes the switches of a project and of the global settings", async () => {
  const at = { createdAt: 1, lastUsedAt: 1 };
  settings.insertProject({ id: "p1", path: "/app", name: "app", baseBranch: "main", ...at });
  const switches = settingsSwitches(() => storeSwitches(settings));
  const project = { scope: "project", projectId: "p1" } as const;
  const global = { scope: "global" } as const;

  await switches.setSkill({ target: project, name: "tdd", mode: "auto" });
  await switches.setExtension({ target: global, id: "lens", enabled: true });
  expect(settings.projectSettings("p1")?.skills).toEqual({ tdd: "auto" });
  expect(await switches.getExtension({ target: global, id: "lens" })).toBe(true);
  expect(await switches.getExtension({ target: project, id: "lens" })).toBeUndefined();

  settings.updateProject({ id: "p1", patch: { removedAt: 2 } });
  await expect(switches.setSkill({ target: project, name: "tdd", mode: "off" })).rejects.toThrow(
    "No project p1",
  );
});
