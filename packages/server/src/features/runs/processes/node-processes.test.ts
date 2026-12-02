import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  listTaggedProcesses,
  nodeProcessEnv,
  parsePs,
  serverKeyOf,
  stopProcesses,
  taggedThread,
} from "./node-processes";

const KEY = serverKeyOf("/data/canopy");

describe("taggedThread", () => {
  it("reads this server's tag from a space- or NUL-separated environment", () => {
    expect(taggedThread(`HOME=/u PI_CANOPY_NODE=${KEY}:5868 PWD=/w`, KEY)).toBe("5868");
    expect(taggedThread(`HOME=/u\0PI_CANOPY_NODE=${KEY}:12\0`, KEY)).toBe("12");
  });

  it("ignores another server's tag and a look-alike variable", () => {
    expect(taggedThread(`PI_CANOPY_NODE=${serverKeyOf("/other")}:5868`, KEY)).toBeUndefined();
    expect(taggedThread(`X_PI_CANOPY_NODE=${KEY}:5868`, KEY)).toBeUndefined();
  });
});

describe("parsePs", () => {
  it("reads the tag from the environment only, never from the arguments", () => {
    const args = [" 101 node vite --port 5173", " 102 rg PI_CANOPY_NODE=" + KEY + ":7"].join("\n");
    const withEnv = [
      ` 101 node vite --port 5173 HOME=/u PI_CANOPY_NODE=${KEY}:5868`,
      ` 102 rg PI_CANOPY_NODE=${KEY}:7 HOME=/u`,
      ` 103 sleep 9 PI_CANOPY_NODE=${KEY}:9`,
    ].join("\n");
    // 103 has no line without its environment (it started between the two calls): skipped.
    expect(parsePs(args, withEnv, KEY)).toEqual([{ pid: 101, threadId: "5868" }]);
  });
});

describe("listTaggedProcesses and stopProcesses (real processes)", () => {
  it("finds a detached grandchild by its inherited tag and stops it", async () => {
    const key = serverKeyOf(`/tmp/node-processes-${process.pid}-${Date.now()}`);
    // A shell that backgrounds a long-running node and exits, as `pnpm dev &` does in a node's bash.
    // Not `sleep`: macOS hides the environment of its own signed binaries from `ps -E`.
    const child = `"${process.execPath}" -e "setTimeout(() => {}, 60000)" >/dev/null 2>&1`;
    const shell = spawn("sh", ["-c", `${child} & echo $!`], {
      env: { ...process.env, ...nodeProcessEnv(key, "42") },
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const pid = await new Promise<number>((resolve) => {
      shell.stdout.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
    });
    try {
      // The child sets up its environment as it starts; give it a moment.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const found = await listTaggedProcesses(key);
      expect(found).toContainEqual({ pid, threadId: "42" });
      expect(await stopProcesses(found.map((p) => p.pid))).toBe(found.length);
      expect(await listTaggedProcesses(key)).toEqual([]);
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already stopped.
      }
    }
  }, 15_000);
});
