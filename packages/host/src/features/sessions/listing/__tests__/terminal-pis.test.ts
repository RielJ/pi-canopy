import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import { claimFiles, findTerminalPis, parseElapsed, type TerminalPi } from "../terminal-pis";

/** `bun --bun vitest` puts a `bun-node-*` folder first on PATH, whose `node` is Bun. */
function pathWithRealNode(): string {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => !basename(dir).startsWith("bun-node-"))
    .join(delimiter);
}

describe("parseElapsed", () => {
  it("reads every ps etime form", () => {
    expect(parseElapsed("00:07")).toBe(7);
    expect(parseElapsed("12:34")).toBe(754);
    expect(parseElapsed("01:02:03")).toBe(3723);
    expect(parseElapsed("2-01:02:03")).toBe(2 * 86_400 + 3723);
    expect(parseElapsed(" 05:00 ")).toBe(300);
    expect(parseElapsed("soon")).toBeUndefined();
  });
});

describe("claimFiles", () => {
  const pi = (pid: number, cwd: string, startedAt: number): TerminalPi => ({ pid, cwd, startedAt });
  const file = (name: string, cwd: string, modifiedAt: number) => ({
    file: name,
    cwd,
    modifiedAt,
  });

  it("claims the newest file changed since the pi started, in its cwd only", () => {
    const claims = claimFiles(
      [pi(10, "/repo", 1_000)],
      [
        file("old.jsonl", "/repo", 500),
        file("live.jsonl", "/repo", 2_000),
        file("older-live.jsonl", "/repo", 1_500),
        file("elsewhere.jsonl", "/other", 3_000),
      ],
    );
    expect([...claims]).toEqual([["live.jsonl", 10]]);
  });

  it("gives two pis in one folder the two newest files, newest pi first", () => {
    const claims = claimFiles(
      [pi(10, "/repo", 1_000), pi(11, "/repo", 1_800)],
      [
        file("a.jsonl", "/repo", 1_200),
        file("b.jsonl", "/repo", 2_000),
        file("c.jsonl", "/repo", 1_900),
      ],
    );
    expect(Object.fromEntries(claims)).toEqual({ "b.jsonl": 11, "c.jsonl": 10 });
  });

  it("claims nothing before a pi wrote", () => {
    expect(claimFiles([pi(10, "/repo", 5_000)], [file("a.jsonl", "/repo", 4_000)]).size).toBe(0);
  });
});

describe("findTerminalPis", () => {
  it.skipIf(process.platform === "win32")(
    "finds a process titled pi with its cwd and start time",
    async () => {
      const cwd = await realpath(tmpdir());
      const child = spawn(
        // A terminal's pi runs on Node; Bun does not show `process.title` to `ps`.
        "node",
        ["-e", "process.title = 'pi'; setInterval(() => {}, 1000)"],
        { cwd, stdio: "ignore", env: { ...process.env, PATH: pathWithRealNode() } },
      );
      try {
        const pid = child.pid;
        if (pid === undefined) throw new Error("no pid");
        let found: TerminalPi | undefined;
        for (let attempt = 0; attempt < 50 && found === undefined; attempt += 1) {
          found = (await findTerminalPis()).find((candidate) => candidate.pid === pid);
          if (found === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(found?.cwd).toBe(cwd);
        expect(found?.startedAt).toBeLessThanOrEqual(Date.now());
        expect(found?.startedAt).toBeGreaterThan(Date.now() - 60_000);
      } finally {
        child.kill();
      }
    },
    // The search alone may take 5 s on a busy machine.
    20_000,
  );
});
