/** Freeing a tab's session on a real pi host that outlived its server. */
import { TerminalSendRequestSchema } from "@pi-canopy/shared/terminal/terminal-requests";
import { afterAll, expect, it, vi } from "vitest";
import { disposePiFixtures } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import { createReleaseTab } from "../release-tab";
import { PROJECT, terminalFixture } from "./terminal-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

it("ends a tab's session mid-turn after a restart, keeps its messages, and is safe to repeat", async () => {
  const t = await terminalFixture();
  t.pi.script([
    { steps: [{ kind: "text", text: "Before the restart" }, { kind: "hold" }], usage: null },
  ]);
  const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
  const page = await t.subscribe(tab.id);
  const message = { requestId: "m1", mode: "prompt", text: "go" };
  await t.tabs.send(tab.id, TerminalSendRequestSchema.parse(message));
  await vi.waitFor(() => expect(page.text()).toContain("Before the restart"), {
    timeout: 20_000,
    interval: 20,
  });

  await t.restart();
  const { hosts } = (t.pi.harness as PiHarness).terminalAccess();
  expect((await hosts()).hostFor(`terminal:${tab.id}`)).toBeDefined();
  const releaseTab = createReleaseTab({ hosts });
  await releaseTab(tab.id);
  expect((await hosts()).hostFor(`terminal:${tab.id}`)).toBeUndefined();
  await releaseTab(tab.id);
  expect(t.savedPrompts(tab.id)).toHaveLength(1);
  t.close();
});
