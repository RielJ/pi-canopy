import { ErrorCodes } from "vscode-jsonrpc/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProtocolError } from "@/features/protocol/connection";
import { type DialogParams, HostDialogs } from "../host-dialogs";

const ASK = { sessionKey: "s1", kind: "confirm", title: "Go?", message: "Really?" } as const;

/** A fake server: records each dialog and lets the test reply, fail or ignore it. */
function fakeServer() {
  const sent: { params: DialogParams; signal: AbortSignal; reply(answer: unknown): void }[] = [];
  const fails: { params: DialogParams; fail(error: unknown): void }[] = [];
  const send = (params: DialogParams, signal: AbortSignal) =>
    new Promise<{ answer: unknown }>((resolve, reject) => {
      sent.push({ params, signal, reply: (answer) => resolve({ answer }) });
      fails.push({ params, fail: reject });
    });
  return { sent, fails, send };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("HostDialogs", () => {
  it("resolves the server's answer and reports the session waiting, then not", async () => {
    const server = fakeServer();
    const changes: number[] = [];
    const dialogs: HostDialogs = new HostDialogs(server.send, (key) =>
      changes.push(dialogs.countFor(key)),
    );

    const asked = dialogs.ask(ASK, { holdMs: 60_000 });
    expect(server.sent[0]?.params).toMatchObject({ ...ASK, timeoutMs: 60_000 });
    expect(server.sent[0]?.params.dialogId).toEqual(expect.any(String));
    server.sent[0]?.reply(true);

    expect(await asked).toBe(true);
    expect(changes).toEqual([1, 0]);
  });

  it("refuses at the hold, and tells the server to stop holding", async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const asked = dialogs.ask(ASK, { holdMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await asked).toBeUndefined();
    expect(server.sent[0]?.signal.aborted).toBe(true);
    expect(dialogs.countFor("s1")).toBe(0);
  });

  it("holds for the extension's timeout when it is shorter", async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const asked = dialogs.ask(ASK, { holdMs: 60_000, timeout: 500 });
    expect(server.sent[0]?.params.timeoutMs).toBe(500);
    await vi.advanceTimersByTimeAsync(500);

    expect(await asked).toBeUndefined();
  });

  it("refuses when the extension aborts", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);
    const controller = new AbortController();

    const asked = dialogs.ask(ASK, { holdMs: 60_000, signal: controller.signal });
    controller.abort();

    expect(await asked).toBeUndefined();
    expect(server.sent[0]?.signal.aborted).toBe(true);
  });

  it("refuses at once with no server connected", async () => {
    const dialogs = new HostDialogs(() => undefined);
    expect(await dialogs.ask(ASK, { holdMs: 60_000 })).toBeUndefined();
    expect(dialogs.countFor("s1")).toBe(0);
  });

  it("keeps waiting through a lost connection, for a restarted server's dialog.answer", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const asked = dialogs.ask(ASK, { holdMs: 60_000 });
    const dialogId = server.sent[0]?.params.dialogId ?? "";
    server.fails[0]?.fail(
      new ProtocolError(ErrorCodes.PendingResponseRejected, "connection got disposed"),
    );
    await Promise.resolve();
    expect(dialogs.countFor("s1")).toBe(1);

    expect(dialogs.answer(dialogId, false)).toBe(true);
    expect(await asked).toBe(false);
    expect(dialogs.answer(dialogId, true)).toBe(false);
  });

  it("refuses when the server fails the request", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const asked = dialogs.ask(ASK, { holdMs: 60_000 });
    server.fails[0]?.fail(new ProtocolError(ErrorCodes.InternalError, "boom"));

    expect(await asked).toBeUndefined();
  });

  it("treats a null answer (the server's hold ran out) as no answer", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const asked = dialogs.ask(ASK, { holdMs: 60_000 });
    server.sent[0]?.reply(null);

    expect(await asked).toBeUndefined();
  });

  it("lists a session's waiting dialogs, and refuses them and new ones during an abort", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);
    const waiting = dialogs.ask(ASK, { holdMs: 60_000 });
    expect(dialogs.openFor("s1")).toEqual([server.sent[0]?.params]);
    expect(dialogs.openFor("s2")).toEqual([]);

    await dialogs.refuseDuring("s1", async () => {
      expect(await waiting).toBeUndefined();
      expect(await dialogs.ask(ASK, { holdMs: 60_000 })).toBeUndefined();
    });

    expect(server.sent).toHaveLength(1);
    void dialogs.ask(ASK, { holdMs: 60_000 });
    expect(server.sent).toHaveLength(2);
    dialogs.cancelSession("s1");
  });

  it("ends a closing session's dialogs only", async () => {
    const server = fakeServer();
    const dialogs = new HostDialogs(server.send);

    const mine = dialogs.ask(ASK, { holdMs: 60_000 });
    void dialogs.ask({ ...ASK, sessionKey: "s2" }, { holdMs: 60_000 });
    dialogs.cancelSession("s1");

    expect(await mine).toBeUndefined();
    expect(dialogs.countFor("s2")).toBe(1);
    dialogs.cancelSession("s2");
  });
});
