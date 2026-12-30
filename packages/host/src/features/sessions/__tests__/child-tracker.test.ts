import { spawn } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createLocalBashOperations, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SCRIPTED_MODEL_REF } from "@/features/testing/scripted-provider";
import { createTestHost, type TestHost } from "@/features/testing/test-host";
import { quote } from "shell-quote";
import { isPiChild, runsCommand } from "../child-tracker";
import type { StatusUpdate } from "../session-registry";

/** How long the fake children live: long enough to see the session wait on them. */
const CHILD_MS = 400;

const hosts: TestHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

/** A fake `pi` on disk that exits after {@link CHILD_MS}, like a plan_multi planner. */
function writeFakePi(dir: string): string {
  const file = join(dir, "pi");
  writeFileSync(file, `#!${process.execPath}\nsetTimeout(() => process.exit(0), ${CHILD_MS});\n`);
  chmodSync(file, 0o755);
  return file;
}

/**
 * The shape of superpowers' plan_multi without the tool's details: `bg_plan` starts a pi child and
 * returns at once, and the child's exit sends the result as a followUp turn. `bg_server` starts a
 * long-lived non-pi child, like the `service` extension's dev server.
 */
function backgroundTools(fakePi: string, sessionFile: string): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "bg_plan",
      label: "Background plan",
      description: "Start a plan in the background.",
      parameters: Type.Object({}),
      execute: async () => {
        const child = spawn(fakePi, ["--mode", "json", "--session", sessionFile], {
          stdio: "ignore",
        });
        child.once("close", () => {
          // A test that closes the session first leaves this pi stale, and sendMessage throws
          // out of the listener as an unhandled error in whatever file runs next.
          try {
            pi.sendMessage(
              { customType: "bg_result", content: "the plan", display: true },
              { triggerTurn: true, deliverAs: "followUp" },
            );
          } catch (error) {
            if (!(error instanceof Error && /stale/.test(error.message))) throw error;
          }
        });
        return { content: [{ type: "text", text: "started" }], details: undefined };
      },
    });
    pi.registerTool({
      name: "bg_server",
      label: "Background server",
      description: "Start a dev server.",
      parameters: Type.Object({}),
      execute: async () => {
        spawn(process.execPath, ["-e", `setTimeout(() => {}, ${CHILD_MS})`], { stdio: "ignore" });
        return { content: [{ type: "text", text: "serving" }], details: undefined };
      },
    });
  };
}

/**
 * The shape of the `bash-handover` extension: the `bash` call returns while its command runs (here at
 * its first output), the end of the command starts a turn, and the end of the session stops the
 * command without a word.
 */
const handover: ExtensionFactory = (pi) => {
  const stopping = new AbortController();
  let job: Promise<void> | undefined;
  pi.registerTool({
    name: "bash",
    label: "bash",
    description: "Run a command and hand it over.",
    parameters: Type.Object({ command: Type.String() }),
    execute: async (_id, { command }, _signal, _onUpdate, { cwd }) => {
      const output = Promise.withResolvers<void>();
      job = createLocalBashOperations()
        .exec(command, cwd, { onData: () => output.resolve(), signal: stopping.signal })
        .then(
          () => pi.sendUserMessage("The command ended.", { deliverAs: "followUp" }),
          (error: unknown) => {
            if (!stopping.signal.aborted) throw error;
          },
        );
      await output.promise;
      return { content: [{ type: "text", text: "still running" }], details: undefined };
    },
  });
  pi.on("session_shutdown", async () => {
    stopping.abort();
    await job;
  });
};

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function hostWithTools(): Promise<TestHost> {
  let tools: ExtensionFactory = () => {};
  const h = await createTestHost({
    extensionFactories: [{ name: "bg", factory: (pi) => tools(pi) }],
  });
  hosts.push(h);
  tools = backgroundTools(
    writeFakePi(h.tempDir("bin")),
    join(h.tempDir("run"), "plan-a.session.jsonl"),
  );
  return h;
}

function openParams(h: TestHost, sessionKey: string) {
  return {
    sessionKey,
    cwd: h.tempDir("cwd"),
    sessionDir: h.tempDir("sessions"),
    role: "terminal" as const,
    readOnly: false,
    checkTerminalPi: false,
    canopyTools: [],
    model: SCRIPTED_MODEL_REF,
  };
}

function statusesOf(h: TestHost, key: string): StatusUpdate[] {
  return h.statuses.filter((update) => update.sessionKey === key);
}

const lastStatus = (h: TestHost, key: string) => statusesOf(h, key).at(-1)?.status;

describe("isPiChild", () => {
  it("counts pi in json mode, by name or as node running pi's cli", () => {
    expect(isPiChild(["pi", "--mode", "json", "-p", "task"])).toBe(true);
    expect(isPiChild(["/usr/local/bin/pi", "--mode", "json"])).toBe(true);
    expect(
      isPiChild(["/usr/bin/node", "/x/node_modules/pi-coding-agent/dist/cli.js", "--mode", "json"]),
    ).toBe(true);
  });

  it("ignores other children and interactive pi", () => {
    expect(isPiChild(["pi"])).toBe(false);
    expect(isPiChild(["pi", "--mode", "rpc"])).toBe(false);
    expect(isPiChild(["/usr/bin/node", "server.js", "--mode", "json"])).toBe(false);
    expect(isPiChild(["/bin/sh", "-c", "pi --mode json"])).toBe(false);
  });
});

describe("bash commands", () => {
  it("knows a command the machine queue wrapped", () => {
    const command = `node -e 'console.log("a")'`;
    const wrapped = quote(["pi-check", "run", "--", "bash", "-c", command]);
    expect(runsCommand(["/bin/bash", "-c", `echo $$ >/tmp/x; ${wrapped}`], [command])).toBe(true);
    expect(runsCommand(["/bin/bash", "-c", "node server.js"], [command])).toBe(false);
  });

  it("lists a bash command until its shell ends, and never a dev server", async () => {
    const h = await hostWithTools();
    h.provider.push(
      {
        kind: "tools",
        calls: [
          { name: "bash", arguments: { command: "sleep 0.4" }, id: "call_bash" },
          { name: "bg_server", arguments: {}, id: "call_server" },
        ],
      },
      { kind: "text", text: "Started." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "run it" });
    const commands = () => h.registry.replay({ sessionKey: "pt_a", sinceSeq: 0 }).commands;
    // The fake dev server runs at the same time and is not listed.
    await vi.waitFor(() => expect(commands()).toEqual([{ ageMs: expect.any(Number) }]));
    // Announced without a read: once when it started and once when it ended.
    await vi.waitFor(() =>
      expect(h.commands.map((update) => update.commands.length)).toEqual([1, 0]),
    );
    expect(commands()).toEqual([]);
  });

  it("closing an idle session ends the command it left running, and no turn tells the node", async () => {
    const h = await createTestHost({
      extensionFactories: [{ name: "handover", factory: handover }],
    });
    hosts.push(h);
    const pidFile = join(h.tempDir("pid"), "pid");
    h.provider.push(
      {
        kind: "tools",
        calls: [
          {
            name: "bash",
            arguments: { command: `echo $$ | tee '${pidFile}'; sleep 60; true` },
            id: "call_bash",
          },
        ],
      },
      { kind: "text", text: "I wait for it." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "run it" });
    await vi.waitFor(() => expect(h.provider.requests).toHaveLength(2));
    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("idle"));
    const pid = await vi.waitFor(() => {
      const read = Number(readFileSync(pidFile, "utf8"));
      expect(read).toBeGreaterThan(1);
      return read;
    });
    // The turn is over, and only the list of commands shows that work goes on.
    expect(h.registry.replay({ sessionKey: "pt_a", sinceSeq: 0 })).toMatchObject({
      status: "idle",
      commands: [{ ageMs: expect.any(Number) }],
    });
    expect(isAlive(pid)).toBe(true);

    await h.registry.close({ sessionKey: "pt_a" });
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false));
    expect(h.provider.requests).toHaveLength(2);
  });
});

describe("a command its shell left behind", () => {
  /** Runs `sleep 60 &` in one bash call and waits for the end of the turn. */
  async function leftBehind(): Promise<{ h: TestHost; pid: number }> {
    const h = await createTestHost();
    hosts.push(h);
    const pidFile = join(h.tempDir("pid"), "pid");
    const command = `sleep 60 >/dev/null 2>&1 & echo $! > '${pidFile}'`;
    h.provider.push(
      { kind: "tools", calls: [{ name: "bash", arguments: { command }, id: "call_bash" }] },
      { kind: "text", text: "Started." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "run it" });
    await vi.waitFor(() => expect(h.provider.requests).toHaveLength(2));
    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("idle"));
    return { h, pid: Number(readFileSync(pidFile, "utf8")) };
  }
  const commands = (h: TestHost) => h.registry.replay({ sessionKey: "pt_a", sinceSeq: 0 }).commands;

  it("is listed until it ends", { timeout: 15_000 }, async () => {
    const { h, pid } = await leftBehind();
    try {
      expect(commands(h)).toEqual([{ ageMs: expect.any(Number) }]);
      expect(h.commands.at(-1)).toEqual({
        sessionKey: "pt_a",
        commands: [{ ageMs: expect.any(Number) }],
      });
    } finally {
      process.kill(pid);
    }
    // Nothing reads the list here: the tracker's own look finds that it ended.
    await vi.waitFor(
      () => expect(h.commands.at(-1)).toEqual({ sessionKey: "pt_a", commands: [] }),
      8000,
    );
    expect(commands(h)).toEqual([]);
  });

  it("outlives a session that closes, and ends when asked to", async () => {
    const { h, pid } = await leftBehind();
    await h.registry.close({ sessionKey: "pt_a" });
    expect(isAlive(pid)).toBe(true);
    process.kill(pid);

    const other = await leftBehind();
    await other.h.registry.endCommands({ sessionKey: "pt_a" });
    expect(commands(other.h)).toEqual([]);
    // An ended process keeps its number until the system collects it.
    await vi.waitFor(() => expect(isAlive(other.pid)).toBe(false));
  });
});

describe("session children", () => {
  it("keeps the session waiting while its pi child lives and until the followUp turn ends", async () => {
    const h = await hostWithTools();
    h.provider.push(
      { kind: "tools", calls: [{ name: "bg_plan", arguments: {}, id: "call_plan" }] },
      { kind: "text", text: "Plan started." },
      { kind: "text", text: "Got the plan." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "plan it" });

    await vi.waitFor(() => expect(h.registry.childCount("pt_a")).toBe(1));
    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("waiting"));
    expect(statusesOf(h, "pt_a").at(-1)?.detail).toBe("1 subagent running");

    await vi.waitFor(() => expect(h.provider.requests).toHaveLength(3), { timeout: 5_000 });
    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("idle"));
    // `idle` is what lets the server call the node done: it came only after the followUp turn.
    const sequence = statusesOf(h, "pt_a").map((update) => update.status);
    expect(sequence.slice(sequence.indexOf("waiting"))).toEqual(["waiting", "running", "idle"]);
  });

  it("does not hold the session for a child that is not pi", async () => {
    const h = await hostWithTools();
    h.provider.push(
      { kind: "tools", calls: [{ name: "bg_server", arguments: {}, id: "call_server" }] },
      { kind: "text", text: "Serving." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "serve it" });

    await vi.waitFor(() => expect(h.provider.requests).toHaveLength(2));
    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("idle"));
    expect(statusesOf(h, "pt_a").some((update) => update.status === "waiting")).toBe(false);
  });

  it("keeps the host busy through a turn and while any child process lives", async () => {
    const h = await hostWithTools();
    h.provider.push(
      { kind: "tools", calls: [{ name: "bg_server", arguments: {}, id: "call_server" }] },
      { kind: "text", text: "Serving." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    expect(h.registry.busy).toBe(false);
    await h.registry.prompt({ sessionKey: "pt_a", text: "serve it" });
    expect(h.registry.busy).toBe(true);

    await vi.waitFor(() => expect(lastStatus(h, "pt_a")).toBe("idle"));
    // The dev server outlives the turn.
    expect(h.registry.busy).toBe(true);
    await vi.waitFor(() => expect(h.registry.busy).toBe(false), { timeout: 5_000 });
  });

  it("gives each session only its own children", async () => {
    const h = await hostWithTools();
    h.provider.push(
      { kind: "tools", calls: [{ name: "bg_plan", arguments: {}, id: "call_plan" }] },
      { kind: "text", text: "Plan started." },
    );
    await h.registry.open(openParams(h, "pt_a"));
    await h.registry.open(openParams(h, "pt_b"));
    await h.registry.prompt({ sessionKey: "pt_a", text: "plan it" });

    await vi.waitFor(() => expect(h.registry.childCount("pt_a")).toBe(1));
    expect(h.registry.childCount("pt_b")).toBe(0);
    expect(statusesOf(h, "pt_b").some((update) => update.status === "waiting")).toBe(false);
  });
});
