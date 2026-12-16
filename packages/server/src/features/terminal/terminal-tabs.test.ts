import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyImmutable } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Cards } from "@/features/engine/cards/cards";
import { HostManager } from "@/features/engine/hosts/host-manager";
import { SessionRouter } from "@/features/engine/hosts/session-router";
import type { PiThreadView } from "@/features/engine/live/live-doc";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { TerminalRefusal, TerminalTabs } from "./terminal-tabs";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { TERMINAL_BUILTIN_COMMANDS } from "@pi-canopy/shared/terminal/terminal-api";
import { openTerminalRelay } from "./terminal-topic";

const newId = () => RequestIdSchema.parse(randomUUID());

const SCRIPTED_EXTENSION = fileURLToPath(
  new URL(
    "../testing/scripted-extension.ts",
    import.meta.resolve("@pi-canopy/host/protocol/host-launch"),
  ),
);
const silent = { info: () => {}, warn: () => {}, error: () => {} };

let root: string;
let cwd: string;
let store: Store;
let manager: HostManager;
let tabs: TerminalTabs;
let cards: Cards;
/** Long enough to answer in time; the late-answer test waits it out. */
const HOLD_MS = 3_000;

beforeAll(async () => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "tt-"));
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "s1" }),
  );
  cwd = join(root, "repo");
  mkdirSync(cwd);
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const router = new SessionRouter({ log: silent });
  manager = new HostManager({
    dataDir: join(root, "data"),
    logsDir: join(root, "logs"),
    log: silent,
    agentDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
    },
    resolveRelease: () => ({
      source: "bundled",
      version: "1.10.0",
      reason: "no-install",
      note: "",
    }),
    bind: router.bind,
    onHostLost: (_record, reason, keys) => router.hostLost(keys, reason),
  });
  cards = new Cards({ store, log: silent, holdMs: { terminal: HOLD_MS, node: HOLD_MS } });
  tabs = new TerminalTabs({
    store,
    router,
    cards,
    hosts: async () => manager,
    projectCwd: (projectId) => (projectId === "p1" ? cwd : undefined),
    log: silent,
  });
});

afterAll(async () => {
  await manager.shutdownAll({ graceful: false });
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function waitFor(what: string, probe: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`no ${what} within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The texts of the view's user and assistant entries, as `kind: text`. */
function transcript(view: PiThreadView | undefined): string[] {
  const turns = (view?.entries ?? []).filter(
    (entry) => entry.kind === "pi.user" || entry.kind === "pi.assistant",
  );
  return turns.flatMap((entry) =>
    (entry.model ?? []).map((message) => {
      const content = "content" in message ? message.content : [];
      const text = (Array.isArray(content) ? content : [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      return `${entry.kind}: ${text}`;
    }),
  );
}

const create = () => tabs.create("p1", { requestId: newId(), fork: false });
const prompt = (tabId: string, text: string, requestId = newId()) =>
  tabs.send(tabId, { requestId, mode: "prompt", text, images: [] });

// Each test drives a real host process.
describe("TerminalTabs", { timeout: 30_000 }, () => {
  it("creates a tab, runs a prompt and titles the tab after it", async () => {
    const tab = await create();
    expect(tab).toMatchObject({ projectId: "p1", cwd, title: "New tab", status: "idle" });
    expect(tabs.list("p1").map((t) => t.id)).toContain(tab.id);

    await prompt(tab.id, "say hello");
    await waitFor("the reply", () =>
      transcript(tabs.view(tab.id)).includes("pi.assistant: Hello from the script."),
    );

    expect(transcript(tabs.view(tab.id))).toEqual([
      "pi.user: say hello",
      "pi.assistant: Hello from the script.",
    ]);
    expect(tabs.get(tab.id)?.title).toBe("say hello");
    expect(tabs.get(tab.id)?.sessionFile).toMatch(/\.jsonl$/);
  });

  it("returns the same tab for a retried create", async () => {
    const requestId = newId();
    const first = await tabs.create("p1", { requestId, fork: false });
    const again = await tabs.create("p1", { requestId, fork: false });
    expect(again.id).toBe(first.id);
    await expect(tabs.create("p2", { requestId, fork: false })).rejects.toThrow(TerminalRefusal);
  });

  it("sends a retried request once", async () => {
    const tab = await create();
    const requestId = newId();
    await prompt(tab.id, "say hello", requestId);
    await prompt(tab.id, "say hello", requestId);
    await waitFor("the reply", () => transcript(tabs.view(tab.id)).length === 2);
    // A second prompt would have run by now: one more user entry, one more reply.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(transcript(tabs.view(tab.id))).toHaveLength(2);
  });

  it("aborts a running prompt and refuses a second prompt while it runs", async () => {
    const tab = await create();
    await prompt(tab.id, "wait a minute");
    await waitFor("the run", () => tabs.get(tab.id)?.status === "running");
    await expect(prompt(tab.id, "say hello")).rejects.toThrow(/steer or follow up/);

    await tabs.abort(tab.id);

    await waitFor("the abort", () => tabs.view(tab.id)?.docs["pi.live"].runFailure !== undefined);
    expect(tabs.view(tab.id)?.docs["pi.live"].runFailure).toEqual({ reason: "aborted" });
    await waitFor("idle", () => tabs.get(tab.id)?.status === "idle");
  });

  it("streams the view as a value then ops that rebuild it", async () => {
    const tab = await create();
    let built: JsonValue | undefined;
    const relay = await openTerminalRelay({
      tabs,
      tabId: tab.id,
      sink: {
        value: (value) => {
          built = value;
        },
        ops: (ops) => {
          if (built === undefined) throw new Error("ops before the value");
          built = applyImmutable(built, ops);
        },
        retired: () => {},
      },
    });
    await prompt(tab.id, "use the probe");
    await waitFor("the answer", () =>
      transcript(tabs.view(tab.id)).includes("pi.assistant: The probe said PROBE OUTPUT."),
    );
    await waitFor("the stream", () => JSON.stringify(built).includes("The probe said"));
    relay?.stop();

    expect(built).toEqual(JSON.parse(JSON.stringify(tabs.view(tab.id))));
  });

  it("closes the tab and its session, keeps the file, and retires watchers", async () => {
    const tab = await create();
    await prompt(tab.id, "say hello");
    await waitFor("the reply", () => transcript(tabs.view(tab.id)).length === 2);
    const file = tabs.get(tab.id)?.sessionFile;
    let retired = false;
    await openTerminalRelay({
      tabs,
      tabId: tab.id,
      sink: { value: () => {}, ops: () => {}, retired: () => (retired = true) },
    });

    const requestId = newId();
    await tabs.close(tab.id, requestId);
    await tabs.close(tab.id, requestId);

    expect(retired).toBe(true);
    expect(tabs.get(tab.id)).toBeUndefined();
    expect(tabs.list("p1").map((t) => t.id)).not.toContain(tab.id);
    expect(manager.hostFor(tab.id)).toBeUndefined();
    expect(file !== undefined && existsSync(file)).toBe(true);
    await expect(prompt(tab.id, "say hello")).rejects.toThrow(TerminalRefusal);
  });

  it("resumes a closed tab's session file in a new tab", async () => {
    const first = await create();
    await prompt(first.id, "say hello");
    await waitFor("the reply", () => transcript(tabs.view(first.id)).length === 2);
    const file = tabs.get(first.id)?.sessionFile;
    await tabs.close(first.id, newId());

    const resumed = await tabs.create("p1", { requestId: newId(), resumeFile: file, fork: false });
    expect(resumed.sessionFile).toBe(file);
    expect(transcript(tabs.view(resumed.id))).toEqual([
      "pi.user: say hello",
      "pi.assistant: Hello from the script.",
    ]);
    await prompt(resumed.id, "say hello");
    await waitFor("the second reply", () => transcript(tabs.view(resumed.id)).length === 4);
  });

  it("refuses a resume file outside the project's folder", async () => {
    const other = join(root, "other.jsonl");
    writeFileSync(
      other,
      `${JSON.stringify({ type: "session", version: 3, id: "x", cwd: "/elsewhere", timestamp: "2026-12-15T00:00:00.000Z" })}\n`,
    );
    await expect(
      tabs.create("p1", { requestId: newId(), resumeFile: other, fork: false }),
    ).rejects.toThrow(/another folder/);
    await expect(
      tabs.create("p1", { requestId: newId(), resumeFile: "relative.jsonl", fork: false }),
    ).rejects.toThrow(/absolute/);
  });

  describe("extension dialogs", () => {
    const cardOf = (tabId: string) =>
      cards
        .openInProject("p1")
        .find((card) => card.owner.type === "terminal" && card.owner.tabId === tabId);
    const answer = (cardId: number, choice: string) =>
      cards.answer(cardId, { requestId: newId(), answer: { kind: "select", choice } });

    it("shows a dialog as a card and hands the answer to the waiting tool", async () => {
      const tab = await create();
      await prompt(tab.id, "pick a color");
      await waitFor("the card", () => cardOf(tab.id) !== undefined);
      const card = cardOf(tab.id);
      expect(card?.prompt).toEqual({
        kind: "select",
        title: "Pick a color",
        options: ["red", "blue"],
      });
      await waitFor("waiting", () => tabs.get(tab.id)?.status === "waiting");
      expect(tabs.view(tab.id)?.docs["canopy.cards"].cards.map((c) => c.id)).toEqual([card?.id]);

      const res = await answer(card?.id ?? 0, "blue");

      expect(res.deliveredLive).toBe(true);
      expect(tabs.view(tab.id)?.docs["canopy.cards"].cards).toEqual([]);
      await waitFor("the reply", () =>
        transcript(tabs.view(tab.id)).includes("pi.assistant: Thanks."),
      );
      expect(JSON.stringify(tabs.view(tab.id))).toContain("picked blue");
      await waitFor("idle", () => tabs.get(tab.id)?.status === "idle");
    });

    it("refuses the dialog after the hold and resumes the tab with a late answer", async () => {
      const tab = await create();
      await prompt(tab.id, "pick a color");
      await waitFor("the card", () => cardOf(tab.id) !== undefined);
      const card = cardOf(tab.id);
      await waitFor(
        "the refusal",
        () => transcript(tabs.view(tab.id)).includes("pi.assistant: Thanks."),
        HOLD_MS + 10_000,
      );
      expect(JSON.stringify(tabs.view(tab.id))).toContain("picked nothing");
      await waitFor("idle", () => tabs.get(tab.id)?.status === "idle");

      const res = await answer(card?.id ?? 0, "red");

      expect(res.deliveredLive).toBe(false);
      await waitFor(
        "the resume reply",
        () => transcript(tabs.view(tab.id)).at(-1) === "pi.assistant: ok",
      );
      expect(transcript(tabs.view(tab.id)).slice(-2)).toEqual([
        `pi.user: The user answered "Pick a color" (card #${card?.id}) after you stopped waiting for it:\n\nred`,
        "pi.assistant: ok",
      ]);
    });

    it("withdraws the tab's cards when it closes", async () => {
      const tab = await create();
      await prompt(tab.id, "pick a color");
      await waitFor("the card", () => cardOf(tab.id) !== undefined);
      const card = cardOf(tab.id);

      await tabs.close(tab.id, newId());

      expect(cards.get(card?.id ?? 0)?.status.state).toBe("withdrawn");
      await expect(answer(card?.id ?? 0, "red")).rejects.toMatchObject({ status: 409 });
    });
  });

  it("passes pi's compaction refusal on as a conflict", async () => {
    const tab = await create();

    await expect(tabs.compact(tab.id, newId())).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/Nothing to compact/),
    });
  });

  it("lists pi's commands, then the TUI built-ins mapped to controls", async () => {
    const tab = await create();
    const commands = await tabs.commands(tab.id);
    const builtins = commands.slice(-TERMINAL_BUILTIN_COMMANDS.length);
    expect(builtins).toEqual(TERMINAL_BUILTIN_COMMANDS);
    expect(builtins.map((command) => command.name)).toEqual([
      "model",
      "new",
      "compact",
      "resume",
      "fork",
    ]);
    const fromPi = commands.slice(0, -TERMINAL_BUILTIN_COMMANDS.length);
    expect(fromPi.every((command) => command.source !== "builtin")).toBe(true);
  });

  it("picks a model and thinking level, keeps them on the tab, and clamps the level", async () => {
    const tab = await create();
    expect(tabs.get(tab.id)).toMatchObject({ model: { provider: "scripted", id: "s1" } });
    const models = await tabs.models(tab.id);
    expect(models.map((model) => [model.id, model.thinkingLevels.at(-1)])).toEqual([
      ["s1", "off"],
      ["s2", "xhigh"],
      ["s3", "off"],
    ]);

    await tabs.setModel(tab.id, { provider: "scripted", id: "s2" });
    const picked = await tabs.setThinking(tab.id, "max");

    expect(picked).toMatchObject({ model: { provider: "scripted", id: "s2" }, thinking: "xhigh" });
    // A restarted server reads the picks back from the store.
    const restarted = new TerminalTabs({
      store,
      router: new SessionRouter({ log: silent }),
      cards: new Cards({ store, log: silent }),
      hosts: async () => manager,
      projectCwd: () => cwd,
      log: silent,
    });
    expect(restarted.get(tab.id)).toMatchObject({
      model: { provider: "scripted", id: "s2" },
      thinking: "xhigh",
    });

    // Back to a model without reasoning: pi turns thinking off.
    expect(await tabs.setModel(tab.id, { provider: "scripted", id: "s1" })).toMatchObject({
      thinking: "off",
    });
    await expect(tabs.setModel(tab.id, { provider: "nope", id: "x" })).rejects.toThrow(
      /no model nope\/x/,
    );
  });

  it("reopens a resumed session on the tab's model", async () => {
    const first = await create();
    await tabs.setModel(first.id, { provider: "scripted", id: "s2" });
    await prompt(first.id, "say hello");
    await waitFor("the reply", () => transcript(tabs.view(first.id)).length === 2);
    const file = tabs.get(first.id)?.sessionFile;
    await tabs.close(first.id, newId());

    const resumed = await tabs.create("p1", { requestId: newId(), resumeFile: file, fork: false });

    expect(resumed.model).toEqual({ provider: "scripted", id: "s2" });
  });

  it("gives the open tab for a file a tab already shows", async () => {
    const first = await create();
    await prompt(first.id, "say hello");
    await waitFor("the reply", () => transcript(tabs.view(first.id)).length === 2);
    const file = tabs.get(first.id)?.sessionFile;
    const again = await tabs.create("p1", { requestId: newId(), resumeFile: file, fork: false });
    expect(again.id).toBe(first.id);
    await tabs.close(first.id, newId());
  });

  describe("History and a pi in a terminal", () => {
    let pi: ChildProcess | undefined;
    afterAll(() => {
      pi?.kill();
    });

    it("lists the session, opens it read-only, refuses sends, and forks it", async () => {
      // A stand-in for `pi` in a terminal: titled `pi`, running in the project's folder. pi takes
      // no lock, so the host finds it by process and claims the file written since it started.
      pi = spawn(process.execPath, ["-e", "process.title = 'pi'; setInterval(() => {}, 1000)"], {
        cwd,
        stdio: "ignore",
      });
      const pid = pi.pid;
      if (pid === undefined) throw new Error("no pid");
      await new Promise((resolve) => setTimeout(resolve, 1_100));

      const first = await create();
      await prompt(first.id, "say hello");
      await waitFor("the reply", () => transcript(tabs.view(first.id)).length === 2);
      const file = tabs.get(first.id)?.sessionFile;
      if (file === undefined) throw new Error("no session file");

      // While the tab has it, History points at the tab and names no other writer.
      const listed = await tabs.history("p1");
      expect(listed.find((entry) => entry.file === file)).toEqual(
        expect.objectContaining({ openTabId: first.id, firstMessage: "say hello" }),
      );
      expect(listed.find((entry) => entry.file === file)?.busy).toBeUndefined();

      await tabs.close(first.id, newId());
      const closed = (await tabs.history("p1")).find((entry) => entry.file === file);
      expect(closed?.busy).toEqual({ by: "pi", pid });
      expect(closed?.openTabId).toBeUndefined();

      const readOnly = await tabs.create("p1", {
        requestId: newId(),
        resumeFile: file,
        fork: false,
      });
      expect(readOnly.readOnly).toEqual({ holder: { by: "pi", pid } });
      expect(transcript(tabs.view(readOnly.id))).toEqual([
        "pi.user: say hello",
        "pi.assistant: Hello from the script.",
      ]);
      await expect(prompt(readOnly.id, "more")).rejects.toThrow(/read-only/);
      await expect(tabs.commands(readOnly.id)).rejects.toThrow(/read-only/);

      const fork = await tabs.create("p1", { requestId: newId(), resumeFile: file, fork: true });
      expect(fork.readOnly).toBeUndefined();
      expect(fork.sessionFile).not.toBe(file);
      expect(transcript(tabs.view(fork.id))).toEqual([
        "pi.user: say hello",
        "pi.assistant: Hello from the script.",
      ]);
      await prompt(fork.id, "say hello");
      await waitFor("the fork's reply", () => transcript(tabs.view(fork.id)).length === 4);
      await tabs.close(readOnly.id, newId());
      await tabs.close(fork.id, newId());
    });

    it("refuses a fork without a file", async () => {
      await expect(tabs.create("p1", { requestId: newId(), fork: true })).rejects.toThrow(
        /fork needs resumeFile/,
      );
    });
  });

  it("refuses an unknown project", async () => {
    await expect(tabs.create("nope", { requestId: newId(), fork: false })).rejects.toThrow(
      /no project/,
    );
  });
});
