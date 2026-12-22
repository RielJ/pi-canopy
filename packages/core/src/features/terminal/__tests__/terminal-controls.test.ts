import { copyFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalSendRequestSchema } from "@pi-canopy/shared/terminal/terminal-requests";
import { lock } from "proper-lockfile";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { disposePiFixtures } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { TerminalTabsDeps } from "../terminal-tabs";
import { PROJECT, terminalFixture } from "./terminal-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

const reply = (value: string): ScriptedTurn => ({
  steps: [{ kind: "text", text: value }],
  usage: null,
});
const send = (requestId: string, message: string) =>
  TerminalSendRequestSchema.parse({ requestId, text: message });
const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

/** A tab whose first turn is done, closed again when `closed`. */
async function answered(options: { closed: boolean; deps?: Partial<TerminalTabsDeps> }) {
  const t = await terminalFixture(options.deps);
  t.pi.script([reply("first answer"), reply("second answer")]);
  const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
  const page = await t.subscribe(tab.id);
  await t.tabs.send(tab.id, send("m1", "one"));
  await until(() => expect(page.text()).toContain("first answer"));
  await until(() => expect(t.tabs.get(tab.id)?.status).toBe("idle"));
  if (options.closed) await t.tabs.close(tab.id, "x1");
  return { t, tab, page, resumeId: tab.resumeId ?? "" };
}

describe("terminal controls", () => {
  it("lists commands, and keeps the model and thinking level on the tab", async () => {
    const { t, tab, page } = await answered({ closed: false });
    const names = (await t.tabs.commands(tab.id)).map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["model", "new", "compact", "resume", "fork"]));
    expect(await t.tabs.setThinking(tab.id, "low")).toMatchObject({ thinking: "low" });
    const { model } = t.pi;
    expect(await t.tabs.setModel(tab.id, model)).toMatchObject({ model });
    expect(page.messages.findLast((each) => each.type === "thread.composer")).toMatchObject({
      composer: { settings: { model, thinkingLevel: "low" } },
    });
    await expect(t.tabs.setThinking(tab.id, "nope")).rejects.toMatchObject({ status: 400 });
    await expect(t.tabs.setModel(tab.id, { provider: "no", id: "model" })).rejects.toMatchObject({
      status: 400,
    });
    t.close();
  });

  it("compacts the context and shows the notice", async () => {
    const { t, tab, page } = await answered({ closed: false });
    t.pi.script([]);
    await t.tabs.send(tab.id, send("m2", "two"));
    await until(() => expect(page.text()).toContain("second answer"));
    await until(() => expect(t.tabs.session(tab.id)?.running).toBe(false));
    await t.tabs.compact(tab.id, "k1");
    await until(() => expect(page.rows().map((row) => row.kind)).toContain("notice"));
    t.close();
  });

  it("lists History, resumes an entry, and gives the open tab for one already shown", async () => {
    const { t, tab, resumeId } = await answered({ closed: true });
    const [entry] = await t.tabs.history(PROJECT);
    // pi counts the system prompt it saves as a message.
    expect(entry).toMatchObject({ resumeId, firstMessage: "one", messageCount: 3 });
    expect(entry?.openTabId).toBeUndefined();

    const resumed = await t.tabs.create(PROJECT, { requestId: "c2", resumeId, fork: false });
    expect(resumed.id).not.toBe(tab.id);
    expect(resumed.readOnly).toBeUndefined();
    expect((await t.subscribe(resumed.id)).text()).toContain("first answer");
    const again = await t.tabs.create(PROJECT, { requestId: "c3", resumeId, fork: false });
    expect(again.id).toBe(resumed.id);
    const [shown] = await t.tabs.history(PROJECT);
    expect(shown).toMatchObject({ openTabId: resumed.id });
    expect(shown?.busy).toBeUndefined();
    t.close();
  });

  it("forks a session into a new file and leaves the source alone", async () => {
    const { t, tab, resumeId } = await answered({ closed: false });
    const fork = await t.tabs.create(PROJECT, { requestId: "c2", resumeId, fork: true });
    expect(fork.resumeId).not.toBe(resumeId);
    const page = await t.subscribe(fork.id);
    expect(page.text()).toContain("first answer");
    await t.tabs.send(fork.id, send("m2", "two"));
    await until(() => expect(page.text()).toContain("second answer"));
    expect(t.savedPrompts(tab.id)).toHaveLength(1);
    expect(t.savedPrompts(fork.id)).toHaveLength(2);
    await expect(t.tabs.create(PROJECT, { requestId: "c4", fork: true })).rejects.toMatchObject({
      status: 400,
    });
    t.close();
  });

  it("shows a session another writer has read-only, until that writer lets go", async () => {
    const { t, resumeId } = await answered({ closed: true });
    const release = await lock(join(t.sessionsDir, resumeId), { realpath: false });
    expect((await t.tabs.history(PROJECT))[0]?.busy).toEqual({ by: "canopy" });
    const tab = await t.tabs.create(PROJECT, { requestId: "c2", resumeId, fork: false });
    expect(tab.readOnly).toEqual({ holder: { by: "canopy" } });
    const page = await t.subscribe(tab.id);
    expect(page.text()).toContain("first answer");
    await expect(t.tabs.send(tab.id, send("m2", "two"))).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Fork into new tab"),
    });
    const fork = await t.tabs.create(PROJECT, { requestId: "c3", resumeId, fork: true });
    expect(fork.readOnly).toBeUndefined();

    await release();
    await t.tabs.send(tab.id, send("m2", "two"));
    await until(() => expect(page.text()).toContain("second answer"));
    expect(t.tabs.get(tab.id)?.readOnly).toBeUndefined();
    t.close();
  });

  it("resumes only a session file of the project's own folder", async () => {
    const { t, resumeId } = await answered({ closed: true });
    const outside = join(t.pi.root, "outside.jsonl");
    copyFileSync(join(t.sessionsDir, resumeId), outside);
    symlinkSync(outside, join(t.sessionsDir, "link.jsonl"));
    writeFileSync(join(t.sessionsDir, "junk.jsonl"), "not a session\n");
    const bad = [
      outside,
      "../../../outside.jsonl",
      join(t.sessionsDir, resumeId),
      `./${resumeId}`,
      "link.jsonl",
      "junk.jsonl",
      "missing.jsonl",
    ];
    for (const [index, id] of bad.entries()) {
      for (const fork of [false, true]) {
        await expect(
          t.tabs.create(PROJECT, { requestId: `bad-${index}-${fork}`, resumeId: id, fork }),
        ).rejects.toMatchObject({ status: 404 });
      }
    }
    expect(await t.tabs.list(PROJECT)).toEqual([]);
    t.close();
  });

  it("opens sessions with the deny list from Settings", async () => {
    const denyList = () => [{ name: "contract.ts", reason: "test" }];
    const t = await terminalFixture({ denyList });
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    // The denied extension is what registers this model.
    await expect(t.tabs.setModel(tab.id, t.pi.model)).rejects.toMatchObject({ status: 400 });
    t.close();
  });
});
