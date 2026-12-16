import { describe, expect, it, vi } from "vitest";
import { ErrorCodes } from "vscode-jsonrpc/node";
import { ProtocolError } from "@/features/protocol/connection";
import { createProxyTools, RESTARTING_TEXT, type SendTool } from "../proxy-tools";

const descriptor = {
  name: "note",
  label: "Note",
  description: "Writes a note",
  parameters: { type: "object", properties: { text: { type: "string" } } },
};
const reply = { content: [{ type: "text" as const, text: "noted" }], isError: false };
const fast = { retryForMs: 200, intervalMs: 5 };

function noteTool(send: SendTool, retry = fast) {
  const [tool] = createProxyTools([descriptor], send, retry);
  if (tool === undefined) throw new Error("no tool");
  return tool;
}

/** Runs the tool the way pi does; only `execute`'s first three arguments are used. */
function run(send: SendTool, signal?: AbortSignal) {
  const tool = noteTool(send);
  return tool.execute("call-1", { text: "hi" }, signal, undefined, undefined as never);
}

describe("createProxyTools", () => {
  it("forwards the call and returns the server's result", async () => {
    const send = vi.fn<SendTool>(() => Promise.resolve(reply));
    expect(await run(send)).toEqual({ content: reply.content, details: undefined });
    expect(send).toHaveBeenCalledWith(
      { toolCallId: "call-1", name: "note", args: { text: "hi" } },
      expect.any(AbortSignal),
    );
  });

  it("retries while no server is connected or the connection drops", async () => {
    const lost = new ProtocolError(ErrorCodes.PendingResponseRejected, "gone");
    const send = vi
      .fn<SendTool>()
      .mockReturnValueOnce(undefined)
      .mockImplementationOnce(() => Promise.reject(lost))
      .mockReturnValue(Promise.resolve(reply));
    expect((await run(send)).content).toEqual(reply.content);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("fails soft once the retry window passes", async () => {
    await expect(run(() => undefined)).rejects.toThrow(RESTARTING_TEXT);
  });

  it("turns a server error result into a tool error, without retrying", async () => {
    const send = vi.fn<SendTool>(() =>
      Promise.resolve({ content: [{ type: "text", text: "bad args" }], isError: true }),
    );
    await expect(run(send)).rejects.toThrow("bad args");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops retrying when the run is aborted", async () => {
    const controller = new AbortController();
    const pending = run(() => undefined, controller.signal);
    controller.abort(new Error("aborted"));
    await expect(pending).rejects.toThrow("aborted");
  });
});
