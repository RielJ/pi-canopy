/** Freeing a tab's session on a real pi host that outlived its server. */
import { existsSync } from "node:fs";
import { afterAll, expect, it, vi } from "vitest";
import { disposePiFixtures, piContractFixture } from "../../__tests__/pi-contract-fixture";
import { PiHarness } from "../../pi-harness";
import { createReleaseTab } from "../release-tab";

afterAll(disposePiFixtures, 60_000);
vi.setConfig({ testTimeout: 60_000 });

it("ends a tab's session mid-turn after a restart, keeps its messages, and is safe to repeat", async () => {
  const fixture = piContractFixture();
  const piOf = (harness: unknown) => {
    if (!(harness instanceof PiHarness)) throw new Error("not the pi harness");
    return harness;
  };
  const sessionKey = "terminal:tab-1";
  fixture.script([
    { steps: [{ kind: "text", text: "Before the restart" }, { kind: "hold" }], usage: null },
  ]);
  const before = await (await piOf(fixture.harness).hosts()).acquire("shared", sessionKey);
  const { file } = await before.connection.request("session.open", {
    sessionKey,
    requestId: "o1",
    role: "terminal",
    cwd: fixture.cwd,
  });
  await before.connection.request("session.prompt", { sessionKey, requestId: "p1", text: "go" });

  const pi = piOf(await fixture.restart());
  expect((await pi.hosts()).hostFor(sessionKey)).toBeDefined();
  const releaseTab = createReleaseTab({ hosts: () => pi.hosts() });
  await releaseTab("tab-1");
  expect((await pi.hosts()).hostFor(sessionKey)).toBeUndefined();
  await releaseTab("tab-1");
  expect(file !== undefined && existsSync(file)).toBe(true);
});
