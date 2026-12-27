import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ModelRef, NodePolicy, type SessionEvent } from "@/features/protocol/messages";
import type { SendCanopyHook, SendCanopyTool } from "@/features/sessions/session-registry";
import {
  SCRIPTED_CACHING_MODEL_REF,
  SCRIPTED_MODEL_REF,
} from "@/features/testing/scripted-provider";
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

const NOTE_TOOL = {
  name: "note",
  label: "Note",
  description: "Writes a note to the tree",
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};

async function openNode(
  h: TestHost,
  sessionKey: string,
  extra: { policy?: (cwd: string) => NodePolicy; model?: ModelRef } = {},
) {
  const cwd = h.tempDir("cwd");
  await h.registry.open({
    sessionKey,
    cwd,
    sessionDir: h.tempDir("sessions"),
    role: "node",
    readOnly: false,
    checkTerminalPi: false,
    canopyTools: [NOTE_TOOL],
    model: extra.model ?? SCRIPTED_MODEL_REF,
    ...(extra.policy ? { policy: extra.policy(cwd) } : {}),
  });
  return cwd;
}

function inner(event: SessionEvent): Record<string, unknown> {
  const value: unknown = event.event;
  return typeof value === "object" && value !== null ? { ...value } : {};
}

/** pi takes the next prompt only after `agent_settled`, not `agent_end`. */
const settled = (key: string) => (event: SessionEvent) =>
  event.sessionKey === key && inner(event)["type"] === "agent_settled";

/** Waits for the session's `n`th settled run. */
function settledRuns(
  h: TestHost,
  key: string,
  n: number,
  timeoutMs?: number,
): Promise<SessionEvent> {
  return h.waitForEvent(() => h.events.filter(settled(key)).length >= n, timeoutMs);
}

function toolResults(h: TestHost, key: string): { isError: unknown; text: string }[] {
  return h.events
    .filter((event) => event.sessionKey === key && inner(event)["type"] === "tool_execution_end")
    .map((event) => {
      const { isError, result } = inner(event);
      return { isError, text: JSON.stringify(result) };
    });
}

const policy =
  (extra: Partial<NodePolicy> = {}) =>
  (cwd: string): NodePolicy => ({
    root: cwd,
    writes: true,
    readable: [],
    readTools: ["read"],
    commands: [],
    hiddenTools: [],
    ...extra,
  });

describe("canopy-node", () => {
  it("round-trips a canopy tool call through the server", async () => {
    const sendTool = vi.fn<SendCanopyTool>(() =>
      Promise.resolve({ content: [{ type: "text", text: "noted: hi" }], isError: false }),
    );
    const h = await host({ sendTool });
    await openNode(h, "pt_1");
    h.provider.push(
      { kind: "tools", calls: [{ name: "note", arguments: { text: "hi" }, id: "tc-1" }] },
      { kind: "text", text: "done" },
    );
    await h.registry.prompt({ sessionKey: "pt_1", text: "write a note" });
    await settledRuns(h, "pt_1", 1);

    expect(h.provider.requests[0]?.toolNames).toContain("note");
    expect(sendTool).toHaveBeenCalledWith(
      { sessionKey: "pt_1", toolCallId: "tc-1", name: "note", args: { text: "hi" } },
      expect.any(AbortSignal),
    );
    expect(toolResults(h, "pt_1")).toEqual([
      { isError: false, text: expect.stringContaining("noted: hi") },
    ]);
  });

  it("appends the server's prompt text once per run and delivers the inbox", async () => {
    const sendHook = vi.fn<SendCanopyHook>(() =>
      Promise.resolve({ systemPromptAppend: "\n\nCANOPY-NODE pt_2", messages: ["from pt_1"] }),
    );
    const h = await host({ sendHook });
    await openNode(h, "pt_2");
    for (const [index, text] of ["one", "two"].entries()) {
      await h.registry.prompt({ sessionKey: "pt_2", text });
      await settledRuns(h, "pt_2", index + 1);
    }
    const [first, second] = h.provider.requests;
    expect(first?.system.endsWith("\n\nCANOPY-NODE pt_2")).toBe(true);
    expect(second?.system).toBe(first?.system);
    expect(sendHook).toHaveBeenCalledWith(
      { sessionKey: "pt_2", hook: "before_agent_start" },
      expect.any(AbortSignal),
    );
    expect(first?.lastUserText).toContain("from pt_1");
  });

  it("blocks writes outside the worktree and follows a pushed policy", async () => {
    const h = await host();
    const cwd = await openNode(h, "pt_3", { policy: policy() });
    const outside = join(h.tempDir("outside"), "x.txt");
    h.provider.push(
      { kind: "tools", calls: [{ name: "write", arguments: { path: outside, content: "x" } }] },
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_3", text: "write outside" });
    await settledRuns(h, "pt_3", 1);
    expect(existsSync(outside)).toBe(false);
    expect(toolResults(h, "pt_3")[0]).toEqual({
      isError: true,
      text: expect.stringContaining("outside the node's worktree"),
    });

    h.registry.setPolicy({ sessionKey: "pt_3", policy: policy({ writes: false })(cwd) });
    const inside = join(cwd, "y.txt");
    h.provider.push(
      { kind: "tools", calls: [{ name: "write", arguments: { path: inside, content: "y" } }] },
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_3", text: "write inside" });
    await settledRuns(h, "pt_3", 2);
    expect(existsSync(inside)).toBe(false);
    expect(toolResults(h, "pt_3")[1]?.text).toContain("this node only reads");
  });

  it("asks the server before a call the guard asks about, and runs it only when approved", async () => {
    const answers = [
      { messages: [], approved: true },
      { messages: [], blockReason: "Waiting on card #7; parked." },
    ];
    const sendHook = vi.fn<SendCanopyHook>((params) =>
      Promise.resolve(
        params.hook === "approval" ? (answers.shift() ?? { messages: [] }) : { messages: [] },
      ),
    );
    const h = await host({ sendHook });
    await openNode(h, "pt_5", { policy: policy() });
    const outside = h.tempDir("outside-approved");
    for (const [index, name] of ["a.txt", "b.txt"].entries()) {
      h.provider.push(
        {
          kind: "tools",
          calls: [
            {
              name: "write",
              arguments: { path: join(outside, name), content: "x" },
              id: `w${index}`,
            },
          ],
        },
        { kind: "text", text: "ok" },
      );
      await h.registry.prompt({ sessionKey: "pt_5", text: `write ${name}` });
      await settledRuns(h, "pt_5", index + 1);
    }

    expect(sendHook).toHaveBeenCalledWith(
      {
        sessionKey: "pt_5",
        hook: "approval",
        toolName: "write",
        toolCallId: "w0",
        reason: expect.stringContaining("outside the node's worktree"),
        input: { path: join(outside, "a.txt"), content: "x" },
      },
      expect.any(AbortSignal),
    );
    expect(existsSync(join(outside, "a.txt"))).toBe(true);
    expect(existsSync(join(outside, "b.txt"))).toBe(false);
    expect(toolResults(h, "pt_5")[1]).toEqual({
      isError: true,
      text: expect.stringContaining("Waiting on card #7; parked."),
    });
  });

  it("offers no hidden tool, refuses a call to one, and offers it again once allowed", async () => {
    const sendTool = vi.fn<SendCanopyTool>(() =>
      Promise.resolve({ content: [{ type: "text", text: "noted" }], isError: false }),
    );
    const h = await host({ sendTool });
    const cwd = await openNode(h, "pt_5", { policy: policy({ hiddenTools: ["note"] }) });
    h.provider.push(
      { kind: "tools", calls: [{ name: "note", arguments: { text: "hi" } }] },
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_5", text: "one" });
    await settledRuns(h, "pt_5", 1);
    expect(h.provider.requests[0]?.toolNames).not.toContain("note");
    expect(h.provider.requests[0]?.toolNames).toContain("read");
    expect(sendTool).not.toHaveBeenCalled();
    expect(toolResults(h, "pt_5")[0]?.isError).toBe(true);

    h.registry.setPolicy({ sessionKey: "pt_5", policy: policy()(cwd) });
    h.provider.push({ kind: "text", text: "ok" });
    await h.registry.prompt({ sessionKey: "pt_5", text: "two" });
    await settledRuns(h, "pt_5", 2);
    expect(h.provider.requests.at(-1)?.toolNames).toContain("note");
  });

  it("offers a tool the policy allows mid-run from the run's next model request", async () => {
    const h = await host();
    const cwd = await openNode(h, "pt_6", { policy: policy({ hiddenTools: ["note"] }) });
    h.provider.fallback = (request) => {
      if (request.answersSinceUser > 0) return { kind: "text", text: "ok" };
      // The server grants the tool while the model's first request is out (`request_tool`).
      h.registry.setPolicy({ sessionKey: "pt_6", policy: policy()(cwd) });
      return { kind: "tools", calls: [{ name: "ls", arguments: {} }] };
    };
    await h.registry.prompt({ sessionKey: "pt_6", text: "one" });
    await settledRuns(h, "pt_6", 1);
    expect(h.provider.requests.map((r) => r.toolNames.includes("note"))).toEqual([false, true]);
  });

  it("aborts a run after maxTurns turns", async () => {
    const h = await host();
    await openNode(h, "pt_4", { policy: policy({ maxTurns: 2 }) });
    h.provider.fallback = () => ({ kind: "tools", calls: [{ name: "ls", arguments: {} }] });
    await h.registry.prompt({ sessionKey: "pt_4", text: "loop" });
    await settledRuns(h, "pt_4", 1);
    expect(h.provider.requests).toHaveLength(2);
  });

  // 41 turns take up to 17 s on a busy machine.
  it("does not limit the turns of a run without maxTurns", { timeout: 40_000 }, async () => {
    const h = await host();
    // Through the schema, as a policy arrives from the server.
    await openNode(h, "pt_4", { policy: (cwd) => NodePolicy.parse(policy()(cwd)) });
    let left = 40;
    h.provider.fallback = () =>
      left-- > 0
        ? { kind: "tools", calls: [{ name: "ls", arguments: {} }] }
        : { kind: "text", text: "done" };
    await h.registry.prompt({ sessionKey: "pt_4", text: "a long task" });
    await settledRuns(h, "pt_4", 1, 30_000);
    expect(h.provider.requests).toHaveLength(41);
  });

  it("sends no cache-warming requests while a node idles", { timeout: 15_000 }, async () => {
    const h = await host();
    await openNode(h, "pt_5", { model: SCRIPTED_CACHING_MODEL_REF });
    // Positive control: a terminal session on the same model warms.
    await h.registry.open({
      sessionKey: "terminal:1",
      cwd: h.tempDir("cwd"),
      sessionDir: h.tempDir("sessions"),
      role: "terminal",
      readOnly: false,
      checkTerminalPi: false,
      canopyTools: [],
      model: SCRIPTED_CACHING_MODEL_REF,
    });
    const big = { kind: "text" as const, text: "ok", usage: { input: 100_000 } };
    h.provider.push(big, big);
    await h.registry.prompt({ sessionKey: "pt_5", text: "node" });
    await h.registry.prompt({ sessionKey: "terminal:1", text: "terminal" });
    await settledRuns(h, "pt_5", 1);
    await settledRuns(h, "terminal:1", 1);
    await vi.waitFor(
      () => expect(h.provider.requests.filter((r) => r.warm).length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 100 },
    );
    const warm = h.provider.requests.filter((request) => request.warm);
    expect(warm.every((request) => request.lastUserText === "terminal")).toBe(true);
  });

  it("reports what each call changed on a watched run and appends the warning", async () => {
    const sendHook = vi.fn<SendCanopyHook>((params) =>
      Promise.resolve(
        params.hook === "before_agent_start"
          ? { messages: [], watchWrites: true }
          : params.hook === "wrote" && params.paths.includes("src/billing/pay.ts")
            ? { messages: [], warning: "Outside your owns: src/billing/pay.ts" }
            : { messages: [] },
      ),
    );
    const h = await host({ sendHook });
    const cwd = await openNode(h, "pt_6");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
    git("init", "-q");
    await writeFile(join(cwd, "README.md"), "r\n");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "init");
    h.provider.push(
      {
        kind: "tools",
        calls: [
          { name: "write", arguments: { path: "src/auth/a.ts", content: "a" }, id: "w1" },
          {
            name: "bash",
            arguments: { command: "mkdir -p src/billing && echo p > src/billing/pay.ts" },
            id: "b1",
          },
          { name: "read", arguments: { path: "README.md" }, id: "r1" },
        ],
      },
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_6", text: "change things" });
    await settledRuns(h, "pt_6", 1);

    const wrote = sendHook.mock.calls
      .map(([params]) => params)
      .filter((params) => params.hook === "wrote");
    expect(wrote).toEqual([
      { sessionKey: "pt_6", hook: "wrote", toolCallId: "w1", paths: ["src/auth/a.ts"] },
      // The write above shows in git status too, but it was dirty before the bash call.
      { sessionKey: "pt_6", hook: "wrote", toolCallId: "b1", paths: ["src/billing/pay.ts"] },
    ]);
    // Calls run in parallel, so results end in any order; only the bash one carries the warning.
    const warned = toolResults(h, "pt_6").filter(({ text }) => text.includes("Outside your owns"));
    expect(warned).toEqual([
      { isError: false, text: expect.stringContaining("Outside your owns: src/billing/pay.ts") },
    ]);
  });

  it("puts its own folders back when a command deleted them, and never reports their files", async () => {
    const sendHook = vi.fn<SendCanopyHook>(() =>
      Promise.resolve({ messages: [], watchWrites: true }),
    );
    const h = await host({ sendHook });
    const cwd = await openNode(h, "pt_8", {
      policy: (root) =>
        NodePolicy.parse({
          root,
          writes: true,
          folders: { scratch: { checkout: root }, shared: { checkout: root, name: "mine" } },
        }),
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
    git("init", "-q");
    const call = (id: string, name: string, args: Record<string, string>) => ({
      kind: "tools" as const,
      calls: [{ name, arguments: args, id }],
    });
    h.provider.push(
      call("b1", "bash", { command: "echo 1 > .pi/canopy/tmp/first" }),
      call("b2", "bash", {
        command: "rm -rf .pi/canopy && mkdir -p .pi/canopy/tmp && echo 2 > .pi/canopy/tmp/b",
      }),
      call("b3", "bash", { command: "git add -A && git clean -fdxq" }),
      call("w1", "write", { path: ".pi/canopy/tmp/w", content: "w" }),
      call("w2", "write", { path: ".pi/canopy/shared/mine/w", content: "w" }),
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_8", text: "go" });
    await settledRuns(h, "pt_8", 1);
    expect(toolResults(h, "pt_8").map(({ isError }) => isError)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(existsSync(join(cwd, ".pi/canopy/tmp/w"))).toBe(true);
    expect(existsSync(join(cwd, ".pi/canopy/shared/mine/w"))).toBe(true);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(sendHook.mock.calls.filter(([params]) => params.hook === "wrote")).toEqual([]);
  });

  it("reports nothing on a run the server does not watch", async () => {
    const sendHook = vi.fn<SendCanopyHook>(() => Promise.resolve({ messages: [] }));
    const h = await host({ sendHook });
    await openNode(h, "pt_7");
    h.provider.push(
      { kind: "tools", calls: [{ name: "write", arguments: { path: "a.ts", content: "a" } }] },
      { kind: "text", text: "ok" },
    );
    await h.registry.prompt({ sessionKey: "pt_7", text: "write" });
    await settledRuns(h, "pt_7", 1);
    expect(sendHook.mock.calls.map(([params]) => params.hook)).toEqual(["before_agent_start"]);
  });
});
