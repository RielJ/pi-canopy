import { existsSync } from "node:fs";
import { join } from "node:path";
import { TerminalSendRequestSchema } from "@pi-canopy/shared/terminal/terminal-requests";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { disposePiFixtures } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import { PROJECT, terminalFixture } from "./terminal-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

const turn = (...steps: ScriptedTurn["steps"]): ScriptedTurn => ({ steps, usage: null });
const text = (value: string) => ({ kind: "text", text: value }) as const;
const hold = { kind: "hold" } as const;
const send = (
  requestId: string,
  message: string,
  mode: "prompt" | "steer" | "followUp" = "prompt",
) => TerminalSendRequestSchema.parse({ requestId, mode, text: message });
const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

describe("terminal tabs", () => {
  it("opens a tab, answers a prompt live, and saves the session in pi's own folder", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("Hello from pi"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    expect(tab).toMatchObject({ projectId: PROJECT, status: "idle", title: "New tab" });
    expect((await t.tabs.create(PROJECT, { requestId: "c1", fork: false })).id).toBe(tab.id);

    const page = await t.subscribe(tab.id);
    await t.tabs.send(tab.id, send("m1", "Say hello\nplease"));
    await until(() => expect(page.rows().map((row) => row.kind)).toEqual(["user", "assistant"]));
    expect(page.text()).toContain("Hello from pi");
    await until(() => expect(t.tabs.get(tab.id)?.status).toBe("idle"));
    expect((await t.tabs.list(PROJECT)).map(({ title }) => title)).toEqual(["Say hello"]);

    expect(existsSync(join(t.sessionsDir, tab.resumeId ?? ""))).toBe(true);
    // A sent request is not sent again.
    await t.tabs.send(tab.id, send("m1", "Say hello\nplease"));
    expect(t.savedPrompts(tab.id)).toHaveLength(1);
    t.close();
  });

  it("shows a running reply from its start to a late subscriber, and aborts it", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("Half a reply"), hold, text("never")), turn(text("Next reply"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    await t.tabs.send(tab.id, send("m1", "go"));
    const early = await t.subscribe(tab.id);
    await until(() => expect(early.text()).toContain("Half a reply"));

    const late = await t.subscribe(tab.id);
    expect(late.text()).toContain("Half a reply");
    expect(late.messages[0]).toMatchObject({ composer: { running: true } });
    await expect(t.tabs.send(tab.id, send("m2", "again"))).rejects.toMatchObject({ status: 409 });

    await t.tabs.abort(tab.id);
    expect(late.messages.findLast((each) => each.type === "thread.composer")).toMatchObject({
      composer: { running: false },
    });
    // The composer's "interrupt" prompts as soon as the abort answers.
    await t.tabs.send(tab.id, send("m3", "instead"));
    await until(() => expect(late.text()).toContain("Next reply"));
    t.close();
  });

  it("steers and follows up a running turn", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("one"), hold), turn(text("two")), turn(text("three"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    const page = await t.subscribe(tab.id);
    await t.tabs.send(tab.id, send("m1", "start"));
    await until(() => expect(page.text()).toContain("one"));
    await t.tabs.send(tab.id, send("m2", "steer it", "steer"));
    await t.tabs.send(tab.id, send("m3", "then this", "followUp"));
    t.release();
    // The last row is "live" until its turn ends, so the text alone is not enough to wait for.
    await until(() =>
      expect(page.rows().map((row) => row.kind)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
      ]),
    );
    expect(page.text()).toContain("three");
    t.close();
  });

  it("takes a running session back after a server restart and never prompts twice", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("Before the restart"), hold, text("After it"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    const before = await t.subscribe(tab.id);
    await t.tabs.send(tab.id, send("m1", "go"));
    await until(() => expect(before.text()).toContain("Before the restart"));

    await t.restart();
    expect((await t.tabs.list(PROJECT))[0]?.status).toBe("running");
    const page = await t.subscribe(tab.id);
    expect(page.text()).toContain("Before the restart");
    await t.tabs.send(tab.id, send("m1", "go"));
    t.release();
    await until(() => expect(page.text()).toContain("After it"));
    await until(() => expect(t.tabs.get(tab.id)?.status).toBe("idle"));
    expect(page.rows().map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(t.savedPrompts(tab.id)).toHaveLength(1);
    t.close();
  });

  it("resumes the file when the host is gone", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("first answer")), turn(text("second answer"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    const page = await t.subscribe(tab.id);
    await t.tabs.send(tab.id, send("m1", "one"));
    await until(() => expect(page.text()).toContain("first answer"));
    await until(() => expect(t.tabs.get(tab.id)?.status).toBe("idle"));

    const pid = await t.hostPid(tab.id);
    process.kill(pid, "SIGKILL");
    await until(() => expect(t.tabs.session(tab.id)).toBeUndefined());
    await t.tabs.send(tab.id, send("m1", "one"));
    await t.tabs.send(tab.id, send("m2", "two"));
    await until(() => expect(page.text()).toContain("second answer"));
    expect(page.text()).toContain("first answer");
    expect(t.savedPrompts(tab.id)).toHaveLength(2);
    t.close();
  });

  it("closes a tab, keeps its file and makes no tree or thread row", async () => {
    const t = await terminalFixture();
    t.pi.script([turn(text("kept"))]);
    const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
    const page = await t.subscribe(tab.id);
    await t.tabs.send(tab.id, send("m1", "one"));
    await until(() => expect(page.text()).toContain("kept"));
    const count = (table: string) => t.store.db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n;
    expect([count("threads"), count("trees")]).toEqual([0, 0]);

    await t.tabs.close(tab.id, "x1");
    await t.tabs.close(tab.id, "x1");
    expect(await t.tabs.list(PROJECT)).toEqual([]);
    expect(existsSync(join(t.sessionsDir, tab.resumeId ?? ""))).toBe(true);
    await expect(t.tabs.send(tab.id, send("m2", "two"))).rejects.toMatchObject({ status: 404 });
    await expect(t.tabs.create("nope", { requestId: "c2", fork: false })).rejects.toMatchObject({
      status: 404,
    });
    t.close();
  });
});
