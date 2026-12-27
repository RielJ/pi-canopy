import { describe, expect, it, vi } from "vitest";
import { ErrorCodes } from "vscode-jsonrpc/node";
import { ProtocolError } from "@/features/protocol/connection";
import { callHook, type HookCall, type SendHook } from "../hook-calls";

const approval: HookCall = {
  hook: "approval",
  toolName: "write",
  toolCallId: "w1",
  reason: "outside the folder",
  input: {},
};
const wrote: HookCall = { hook: "wrote", toolCallId: "w1", paths: ["a.txt"] };
const approved = { messages: [], approved: true };
const lost = () =>
  Promise.reject(new ProtocolError(ErrorCodes.PendingResponseRejected, "connection gone"));
const times = { timeoutMs: 20, awayMs: 60, intervalMs: 2 };

/** A server that got the request and does not reply until the request is aborted. */
const silent: SendHook = (_call, signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

describe("callHook", () => {
  it("waits for an approval longer than for any other hook", async () => {
    const late: SendHook = () =>
      new Promise((resolve) => setTimeout(() => resolve(approved), times.timeoutMs * 4));
    expect(await callHook(late, approval, { signal: undefined, times })).toEqual(approved);
    expect(await callHook(silent, wrote, { signal: undefined, times })).toBeUndefined();
  });

  it("sends an approval again to the next server", async () => {
    const send = vi
      .fn<SendHook>()
      .mockImplementationOnce(lost)
      .mockReturnValueOnce(undefined)
      .mockResolvedValue(approved);
    // Long, so a busy machine cannot use it up between two sends.
    const patient = { ...times, awayMs: 10_000 };
    expect(await callHook(send, approval, { signal: undefined, times: patient })).toEqual(approved);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("gives up on an approval when no server comes back", async () => {
    expect(await callHook(() => undefined, approval, { signal: undefined, times })).toBeUndefined();
  });

  it("ends an approval's wait with the run", async () => {
    const run = new AbortController();
    const waiting = callHook(silent, approval, { signal: run.signal, times });
    run.abort();
    expect(await waiting).toBeUndefined();
  });

  it("skips another hook when the connection goes", async () => {
    const send = vi.fn<SendHook>(lost);
    expect(await callHook(send, wrote, { signal: undefined, times })).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
