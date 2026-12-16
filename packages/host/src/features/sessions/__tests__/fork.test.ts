import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionFile } from "@/features/protocol/read-session";
import { ForkSourceError, writeSessionFork } from "../fork";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canopy-fork-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const say = (sm: SessionManager, text: string) =>
  sm.appendMessage({ role: "user", content: text, timestamp: 1 });

/** A source whose newest entry sits on an abandoned branch: one → two, then one → three. */
function source() {
  const sm = SessionManager.create("/src", join(root, "parent"));
  const one = say(sm, "one");
  const two = say(sm, "two");
  sm.branch(one);
  const three = say(sm, "three");
  // pi writes the file only once an assistant reply lands.
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "m",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  });
  const file = sm.getSessionFile();
  if (file === undefined) throw new Error("no file");
  return { file, id: sm.getSessionId(), one, two, three };
}

const texts = async (file: string) =>
  (await readSessionFile(file)).entries.map(({ entry }) =>
    "message" in entry ? JSON.stringify(entry.message).match(/"content":"(\w+)"/)?.[1] : entry.type,
  );

describe("writeSessionFork", () => {
  it("keeps only the path to the leaf, with the source's session id when asked", async () => {
    const src = source();
    const sessionDir = join(root, "sessions", "n1");
    const file = await writeSessionFork({
      source: src.file,
      cwd: "/fork",
      sessionDir,
      leafId: src.two,
      reuseSessionId: true,
    });

    const contents = await readSessionFile(file);
    expect(contents.header).toMatchObject({ id: src.id, cwd: "/fork", parentSession: src.file });
    expect(contents.entries.map(({ entry }) => entry.id)).toEqual([src.one, src.two]);
    expect(await texts(file)).toEqual(["one", "two"]);
    expect(await readdir(sessionDir)).toEqual([file.slice(sessionDir.length + 1)]);
  });

  it("forks at the newest entry with a new id, and pi opens the fork where it ends", async () => {
    const src = source();
    const sessionDir = join(root, "sessions", "n2");
    const file = await writeSessionFork({
      source: src.file,
      cwd: "/fork",
      sessionDir,
      reuseSessionId: false,
    });

    expect(await texts(file)).toEqual(["one", "three", undefined]);
    const opened = SessionManager.open(file, sessionDir);
    expect(opened.getSessionId()).not.toBe(src.id);
    expect(opened.getBranch().map((entry) => entry.id)).toEqual(
      (await readSessionFile(file)).entries.map(({ entry }) => entry.id),
    );
  });

  it("returns the fork already in the folder, so a retry after a crash does not fork twice", async () => {
    const src = source();
    const sessionDir = join(root, "sessions", "n4");
    const options = { source: src.file, cwd: "/fork", sessionDir, reuseSessionId: true };
    const first = await writeSessionFork({ ...options, leafId: src.one });

    expect(await writeSessionFork(options)).toBe(first);
    expect(await readdir(sessionDir)).toHaveLength(1);
    expect(await texts(first)).toEqual(["one"]);
  });

  it("refuses an entry the source does not have", async () => {
    const src = source();
    await expect(
      writeSessionFork({
        source: src.file,
        cwd: "/fork",
        sessionDir: join(root, "n3"),
        leafId: "nope",
        reuseSessionId: true,
      }),
    ).rejects.toThrow(ForkSourceError);
  });
});
