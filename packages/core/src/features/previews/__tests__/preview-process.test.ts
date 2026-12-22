/** Real process groups: a stop reaches what the shell started, also after the shell is gone. */
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  groupAlive,
  LogLines,
  type PreviewProcess,
  previewEnv,
  spawnPreview,
} from "../preview-process";

const started: PreviewProcess[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((each) => each.stop(0)));
});

/** Starts `command` and resolves once it printed `up`. */
async function startUp(command: string): Promise<{ process: PreviewProcess; pgid: number }> {
  let up = (): void => undefined;
  const printed = new Promise<void>((resolve) => (up = resolve));
  const process = spawnPreview({
    command,
    cwd: tmpdir(),
    env: previewEnv(),
    onLine: (line) => line === "up" && up(),
  });
  started.push(process);
  await printed;
  if (process.pid === undefined) throw new Error("not started");
  return { process, pgid: process.pid };
}

describe("spawnPreview", () => {
  it("stops a child that outlived the shell", async () => {
    const { process, pgid } = await startUp("sleep 60 & echo up");
    expect((await process.exited).code).toBe(0);
    expect(groupAlive(pgid)).toBe(true);
    await process.stop();
    expect(groupAlive(pgid)).toBe(false);
  });

  it("kills a group that ignores SIGTERM after the grace", async () => {
    const { process, pgid } = await startUp("trap '' TERM; echo up; while :; do sleep 1; done");
    await process.stop(200);
    expect(groupAlive(pgid)).toBe(false);
  });
});

describe("LogLines", () => {
  it("keeps the last 500 lines without ANSI codes", () => {
    const log = new LogLines();
    for (let index = 0; index <= 500; index++) log.push(`\u001b[32mline ${index}\u001b[0m`);
    expect(log.lines()).toHaveLength(500);
    expect([log.lines()[0], log.lines().at(-1)]).toEqual(["line 1", "line 500"]);
  });
});
