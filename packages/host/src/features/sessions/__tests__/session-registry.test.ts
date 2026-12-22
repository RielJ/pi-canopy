import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INVALID_PARAMS, ProtocolError } from "@/features/protocol/connection";
import { HOST_ERROR, type SessionEvent } from "@/features/protocol/messages";
import { readSessionFile } from "@/features/protocol/read-session";
import { CanopyEntriesEvent } from "@/features/protocol/session-entries";
import { writeFolderExtension } from "@/features/testing/fixture-extensions";
import { SCRIPTED_MODEL_REF } from "@/features/testing/scripted-provider";
import { PICK_OPTIONS, PICK_TITLE, registerTestTools } from "@/features/testing/scripted-extension";
import { DIALOG_HOLD_MS, type DialogParams } from "../dialogs/host-dialogs";
import type { TerminalPi } from "../listing/terminal-pis";
import { createTestHost, type TestHost } from "@/features/testing/test-host";

const hosts: TestHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

async function host(options: Parameters<typeof createTestHost>[0] = {}): Promise<TestHost> {
  const created = await createTestHost(options);
  hosts.push(created);
  return created;
}

function openParams(
  h: TestHost,
  sessionKey: string,
  extra: { file?: string; forkFrom?: string; sessionDir?: string; checkTerminalPi?: boolean } = {},
) {
  return {
    sessionKey,
    cwd: h.tempDir("cwd"),
    sessionDir: extra.sessionDir ?? h.tempDir("sessions"),
    role: "terminal" as const,
    readOnly: false,
    checkTerminalPi: extra.checkTerminalPi ?? false,
    canopyTools: [],
    model: SCRIPTED_MODEL_REF,
    ...(extra.file ? { file: extra.file } : {}),
    ...(extra.forkFrom ? { forkFrom: extra.forkFrom } : {}),
  };
}

function eventType(event: SessionEvent): unknown {
  const inner: unknown = event.event;
  return typeof inner === "object" && inner !== null && "type" in inner ? inner.type : undefined;
}

const isAgentEnd = (key: string) => (event: SessionEvent) =>
  event.sessionKey === key && eventType(event) === "agent_end";

/** The protocol error code `promise` rejects with, or "resolved"/"not a ProtocolError". */
async function rejectionCode(promise: Promise<unknown>): Promise<number | string> {
  const error: unknown = await promise.then(
    () => "resolved",
    (caught: unknown) => caught,
  );
  if (error === "resolved") return error;
  return error instanceof ProtocolError ? error.code : "not a ProtocolError";
}

describe("SessionRegistry", () => {
  it("streams a scripted prompt to agent_end with seqs counting up from 1", async () => {
    const h = await host();
    h.provider.push({ kind: "text", text: "hello from the script" });
    const opened = await h.registry.open(openParams(h, "pt_a"));
    // Opening sends the entries pi appended while creating the session.
    expect(opened.lastSeq).toBe(h.events.length);

    await h.registry.prompt({ sessionKey: "pt_a", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_a"));

    const seqs = h.events.map((event) => event.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(h.events.map(eventType)).toEqual(
      expect.arrayContaining(["agent_start", "message_update", "agent_end"]),
    );
    expect(h.provider.requests).toHaveLength(1);
    expect(h.statuses.map((update) => update.status)).toEqual(
      expect.arrayContaining(["idle", "running"]),
    );
    // The transcript reached the session file.
    expect(readFileSync(opened.file, "utf8")).toContain("hello from the script");
  });

  it("sends each appended entry once, with the ordinal it has in the session file", async () => {
    const h = await host();
    h.provider.push(
      { kind: "tools", calls: [{ name: "ls", arguments: { path: "." } }] },
      { kind: "text", text: "listed" },
      { kind: "text", text: "second answer" },
    );
    const opened = await h.registry.open(openParams(h, "pt_a"));
    const settled = (times: number) => () =>
      h.events.filter((event) => eventType(event) === "agent_settled").length >= times;
    await h.registry.prompt({ sessionKey: "pt_a", text: "list it" });
    await h.waitForEvent(settled(1));
    await h.registry.prompt({ sessionKey: "pt_a", text: "again" });
    await h.waitForEvent(settled(2));
    await h.registry.close({ sessionKey: "pt_a" });

    const sent = h.events.flatMap((event) => {
      const parsed = CanopyEntriesEvent.safeParse(event.event);
      return parsed.success
        ? parsed.data.entries.map((entry, i) => [parsed.data.first + i, entry.id])
        : [];
    });
    const inFile = (await readSessionFile(opened.file)).entries.map((e) => [e.ordinal, e.entry.id]);
    expect(sent).toEqual(inFile);
    // user, assistant(tool call), tool result, assistant, user, assistant, plus pi's own entries.
    expect(inFile.length).toBeGreaterThanOrEqual(6);
  });

  it("opens a new session in a session folder pi has not created yet", async () => {
    const h = await host();
    const sessionDir = join(h.tempDir("root"), "not-yet", "sessions");

    const opened = await h.registry.open(openParams(h, "terminal:new", { sessionDir }));

    expect(dirname(opened.file)).toBe(sessionDir);
  });

  it("replays from the middle of a stream", async () => {
    const h = await host();
    h.provider.push({ kind: "text", text: "one two three" });
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_a"));

    const middle = Math.floor(h.events.length / 2);
    const replay = h.registry.replay({ sessionKey: "pt_a", sinceSeq: middle });
    expect(replay.gap).toBeUndefined();
    expect(replay.events).toEqual(h.events.slice(middle));
  });

  it("reports a gap when the replay buffer dropped events", async () => {
    const h = await host({ replayCapacity: 2 });
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_a"));

    const replay = h.registry.replay({ sessionKey: "pt_a", sinceSeq: 0 });
    expect(replay.events).toHaveLength(2);
    expect(replay.gap?.fromSeq).toBe(1);
  });

  it("refuses a second host on a file another host holds, with `locked`", async () => {
    const first = await host();
    first.provider.push({ kind: "text", text: "saved" });
    const sessionDir = first.tempDir("shared-sessions");
    const opened = await first.registry.open(openParams(first, "pt_a", { sessionDir }));
    await first.registry.prompt({ sessionKey: "pt_a", text: "hi" });
    await first.waitForEvent(isAgentEnd("pt_a"));

    const second = await host();
    expect(
      await rejectionCode(
        second.registry.open(openParams(second, "pt_b", { file: opened.file, sessionDir })),
      ),
    ).toBe(HOST_ERROR.locked);

    // After the first host closes the session, the second one can take it.
    await first.registry.close({ sessionKey: "pt_a" });
    const reopened = await second.registry.open(
      openParams(second, "pt_b", { file: opened.file, sessionDir }),
    );
    expect(reopened.file).toBe(opened.file);
  });

  it("refuses a second open of the same key, and calls on unknown keys", async () => {
    const h = await host();
    const params = openParams(h, "pt_a");
    await h.registry.open(params);
    expect(await rejectionCode(h.registry.open(params))).toBe(HOST_ERROR.alreadyOpen);
    expect(await rejectionCode(h.registry.prompt({ sessionKey: "pt_missing", text: "hi" }))).toBe(
      HOST_ERROR.unknownSession,
    );
  });

  it("opens on a settings default model whose provider an extension registers", async () => {
    const h = await host();
    writeFileSync(
      join(h.agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: SCRIPTED_MODEL_REF.provider,
        defaultModel: SCRIPTED_MODEL_REF.modelId,
      }),
    );
    const { model: _model, ...noModel } = openParams(h, "pt_default");

    await h.registry.open(noModel);
    await h.registry.prompt({ sessionKey: "pt_default", text: "hi" });

    await h.waitForEvent(isAgentEnd("pt_default"));
    expect(h.provider.requests).toHaveLength(1);
  });

  it("sends an extension dialog to the server, waits, and gives the tool the answer", async () => {
    const asked: DialogParams[] = [];
    const h = await host({
      extensionFactories: [{ name: "test-tools", factory: registerTestTools }],
      sendDialog: (params) => {
        asked.push(params);
        // The user answers a moment later.
        return new Promise((resolve) => setTimeout(() => resolve({ answer: "blue" }), 50));
      },
    });
    await h.registry.open(openParams(h, "pt_dialog"));
    h.provider.push(
      { kind: "tools", calls: [{ name: "pick", arguments: {}, id: "call_pick" }] },
      { kind: "text", text: "Thanks." },
    );

    await h.registry.prompt({ sessionKey: "pt_dialog", text: "pick" });
    // The status goes back to idle at agent_settled, after agent_end.
    await h.waitForEvent((e) => e.sessionKey === "pt_dialog" && eventType(e) === "agent_settled");

    expect(asked).toEqual([
      expect.objectContaining({
        sessionKey: "pt_dialog",
        kind: "select",
        title: PICK_TITLE,
        options: PICK_OPTIONS,
        timeoutMs: DIALOG_HOLD_MS.terminal,
      }),
    ]);
    const statuses = h.statuses.filter((s) => s.sessionKey === "pt_dialog").map((s) => s.status);
    expect(statuses).toEqual(["idle", "running", "waiting", "running", "idle"]);
    const toolEnd = h.events.find(
      (e) => e.sessionKey === "pt_dialog" && eventType(e) === "tool_execution_end",
    );
    expect(JSON.stringify(toolEnd?.event)).toContain("picked blue");
  });

  it("queues a prompt on a busy session only when it says how", async () => {
    // The dialog keeps the turn busy until the test answers it.
    let answer: (value: { answer: string }) => void = () => undefined;
    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      markAsked = resolve;
    });
    const h = await host({
      extensionFactories: [{ name: "test-tools", factory: registerTestTools }],
      sendDialog: () => {
        markAsked();
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    });
    await h.registry.open(openParams(h, "pt_busy"));
    h.provider.push(
      { kind: "tools", calls: [{ name: "pick", arguments: {}, id: "call_pick" }] },
      { kind: "text", text: "Picked." },
      { kind: "text", text: "Read the note." },
    );

    await h.registry.prompt({ sessionKey: "pt_busy", text: "pick" });
    await asked;
    const refused = await rejectionCode(
      h.registry.prompt({ sessionKey: "pt_busy", text: "no queue", requestId: "r1" }),
    );
    await h.registry.prompt({
      sessionKey: "pt_busy",
      text: "a note from the parent",
      requestId: "r2",
      whenBusy: "followUp",
    });
    answer({ answer: "blue" });
    await h.waitForEvent((e) => e.sessionKey === "pt_busy" && eventType(e) === "agent_settled");

    expect(refused).not.toBe("resolved");
    expect(h.provider.requests).toHaveLength(3);
    expect(JSON.stringify(h.provider.requests[2])).toContain("a note from the parent");
    expect(JSON.stringify(h.provider.requests)).not.toContain("no queue");
  });

  it("refuses a dialog when no server takes it", async () => {
    const h = await host({
      extensionFactories: [{ name: "test-tools", factory: registerTestTools }],
    });
    await h.registry.open(openParams(h, "pt_alone"));
    h.provider.push(
      { kind: "tools", calls: [{ name: "pick", arguments: {}, id: "call_pick" }] },
      { kind: "text", text: "Thanks." },
    );

    await h.registry.prompt({ sessionKey: "pt_alone", text: "pick" });
    await h.waitForEvent(isAgentEnd("pt_alone"));

    const toolEnd = h.events.find(
      (e) => e.sessionKey === "pt_alone" && eventType(e) === "tool_execution_end",
    );
    expect(JSON.stringify(toolEnd?.event)).toContain("picked nothing");
  });

  it("refuses a model nobody registered", async () => {
    const h = await host();
    expect(
      await rejectionCode(
        h.registry.open({ ...openParams(h, "pt_a"), model: { provider: "nope", modelId: "x" } }),
      ),
    ).toBe(HOST_ERROR.unknownModel);
    // The failed open released its lock and key.
    await h.registry.open(openParams(h, "pt_a"));
  });

  it("keeps denied extensions away from the model and reports them", async () => {
    const h = await host({
      denyLists: { node: [{ name: "denied-ext", reason: "for the test" }], terminal: [] },
    });
    writeFolderExtension(h.agentDir, "denied-ext", "denied_tool");
    writeFolderExtension(h.agentDir, "kept-ext", "kept_tool");

    const opened = await h.registry.open({ ...openParams(h, "pt_node"), role: "node" });
    await h.registry.prompt({ sessionKey: "pt_node", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_node"));

    expect(opened.warnings).toContain("denied denied-ext: for the test");
    const tools = h.provider.requests[0]?.toolNames ?? [];
    expect(tools).toContain("kept_tool");
    expect(tools).not.toContain("denied_tool");

    // The terminal role has no deny list, so the same extension loads there.
    await h.registry.open(openParams(h, "pt_term"));
    await h.registry.prompt({ sessionKey: "pt_term", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_term"));
    expect(h.provider.requests[1]?.toolNames).toContain("denied_tool");
  });

  it("uses the open's deny list over the role's default", async () => {
    const h = await host({
      denyLists: { node: [{ name: "denied-ext", reason: "default" }], terminal: [] },
    });
    writeFolderExtension(h.agentDir, "denied-ext", "denied_tool");
    writeFolderExtension(h.agentDir, "kept-ext", "kept_tool");

    const opened = await h.registry.open({
      ...openParams(h, "pt_node"),
      role: "node",
      deny: [{ name: "kept-ext", reason: "from Settings" }],
    });
    await h.registry.prompt({ sessionKey: "pt_node", text: "hi" });
    await h.waitForEvent(isAgentEnd("pt_node"));

    expect(opened.warnings).toEqual(["denied kept-ext: from Settings"]);
    const tools = h.provider.requests[0]?.toolNames ?? [];
    expect(tools).toContain("denied_tool");
    expect(tools).not.toContain("kept_tool");
  });
});

async function rejection(promise: Promise<unknown>): Promise<ProtocolError> {
  const error: unknown = await promise.then(
    () => new Error("resolved"),
    (caught: unknown) => caught,
  );
  if (!(error instanceof ProtocolError)) throw new Error(`expected a ProtocolError: ${error}`);
  return error;
}

describe("SessionRegistry: History", () => {
  /** A session with one exchange, saved and closed, by a first host. */
  async function savedSession(h: TestHost, sessionDir: string, key = "pt_saved") {
    h.provider.push({ kind: "text", text: "the reply" });
    const opened = await h.registry.open(openParams(h, key, { sessionDir }));
    await h.registry.prompt({ sessionKey: key, text: "fix the bug" });
    await h.waitForEvent(isAgentEnd(key));
    return opened.file;
  }

  it("lists saved sessions with who else writes them", async () => {
    const pis: TerminalPi[] = [];
    const first = await host({ terminalPis: () => Promise.resolve(pis) });
    const sessionDir = first.tempDir("history");
    const file = await savedSession(first, sessionDir);
    const cwd = (await readSessionFile(file)).header?.cwd ?? "";

    // Open in this host: another host sees canopy's lock.
    const second = await host({ terminalPis: () => Promise.resolve(pis) });
    const listed = await second.registry.listSessions({ cwd, sessionDir });
    expect(listed.sessions).toEqual([
      expect.objectContaining({
        file,
        cwd,
        firstMessage: "fix the bug",
        messageCount: 3,
        busy: { by: "canopy" },
      }),
    ]);

    // Closed, and a `pi` started in that folder before it was written: the `pi` has it.
    await first.registry.close({ sessionKey: "pt_saved" });
    pis.push({ pid: 4242, cwd, startedAt: 0 });
    const again = await second.registry.listSessions({ cwd, sessionDir });
    expect(again.sessions[0]?.busy).toEqual({ by: "pi", pid: 4242 });
  });

  it("refuses a file a terminal pi writes when asked to check, naming the pid", async () => {
    const pis: TerminalPi[] = [];
    const h = await host({ terminalPis: () => Promise.resolve(pis) });
    const sessionDir = h.tempDir("history");
    const file = await savedSession(h, sessionDir);
    await h.registry.close({ sessionKey: "pt_saved" });
    const cwd = (await readSessionFile(file)).header?.cwd ?? "";
    pis.push({ pid: 4242, cwd, startedAt: 0 });

    const params = { ...openParams(h, "pt_resume", { file, sessionDir }), cwd };
    const error = await rejection(h.registry.open({ ...params, checkTerminalPi: true }));
    expect(error.code).toBe(HOST_ERROR.locked);
    expect(error.data).toEqual({ holder: { by: "pi", pid: 4242 } });

    // Without the check (a tab reopening its own file), the open goes ahead.
    const opened = await h.registry.open(params);
    expect(opened.file).toBe(file);
  });

  it("forks a file another host holds into a new session with its transcript", async () => {
    const first = await host();
    const sessionDir = first.tempDir("history");
    const file = await savedSession(first, sessionDir);
    const cwd = (await readSessionFile(file)).header?.cwd ?? "";

    const second = await host();
    const held = await rejection(
      second.registry.open({ ...openParams(second, "pt_b", { file, sessionDir }), cwd }),
    );
    expect(held.data).toEqual({ holder: { by: "canopy" } });

    const fork = await second.registry.open({
      ...openParams(second, "pt_fork", { forkFrom: file, sessionDir }),
      cwd,
    });
    expect(fork.file).not.toBe(file);
    second.provider.push({ kind: "text", text: "forked reply" });
    await second.registry.prompt({ sessionKey: "pt_fork", text: "go on" });
    await second.waitForEvent(isAgentEnd("pt_fork"));
    const copy = readFileSync(fork.file, "utf8");
    expect(copy).toContain("fix the bug");
    expect(copy).toContain("forked reply");
    // The source is untouched.
    expect(readFileSync(file, "utf8")).not.toContain("forked reply");
  });

  it("forks at an entry with the source's pi session id into the node's own folder", async () => {
    const first = await host();
    const file = await savedSession(first, first.tempDir("history"));
    const source = await readSessionFile(file);
    const prompt = source.entries.find(({ entry }) => entry.type === "message")?.entry;
    if (prompt === undefined || source.header === undefined) throw new Error("no prompt");

    const second = await host();
    const sessionDir = join(second.tempDir("sessions"), "pt_fork");
    const fork = await second.registry.open({
      ...openParams(second, "pt_fork", { forkFrom: file, sessionDir }),
      forkLeaf: prompt.id,
      reuseSessionId: true,
    });
    expect(fork.piSessionId).toBe(source.header.id);
    expect(fork.file.startsWith(sessionDir)).toBe(true);
    // The reply after the prompt is cut, and the fork goes on from the prompt.
    expect(readFileSync(fork.file, "utf8")).not.toContain("the reply");
    second.provider.push({ kind: "text", text: "forked reply" });
    await second.registry.prompt({ sessionKey: "pt_fork", text: "go on" });
    await second.waitForEvent(isAgentEnd("pt_fork"));
    const forked = await readSessionFile(fork.file);
    const ids = (entries: typeof forked.entries) => entries.map(({ entry }) => entry.id);
    const upToPrompt = ids(source.entries).slice(0, ids(source.entries).indexOf(prompt.id) + 1);
    expect(ids(forked.entries).slice(0, upToPrompt.length)).toEqual(upToPrompt);
    expect(readFileSync(fork.file, "utf8")).toContain("forked reply");
  });

  it("refuses forkLeaf without forkFrom, and an entry the source lacks", async () => {
    const h = await host();
    const without = await rejection(h.registry.open({ ...openParams(h, "pt_x"), forkLeaf: "e1" }));
    expect(without.code).toBe(INVALID_PARAMS);
    const file = await savedSession(h, h.tempDir("history"));
    const missing = await rejection(
      h.registry.open({ ...openParams(h, "pt_y", { forkFrom: file }), forkLeaf: "nope" }),
    );
    expect(missing.code).toBe(INVALID_PARAMS);
  });

  it("refuses file and forkFrom together", async () => {
    const h = await host();
    const error = await rejection(
      h.registry.open(openParams(h, "pt_x", { file: "/a.jsonl", forkFrom: "/b.jsonl" })),
    );
    expect(error.code).toBe(INVALID_PARAMS);
  });
});
