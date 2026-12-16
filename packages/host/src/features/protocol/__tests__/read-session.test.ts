import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionFile, UnsupportedSessionVersion } from "../read-session";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "read-session-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const header = (version?: number) =>
  JSON.stringify({
    type: "session",
    ...(version === undefined ? {} : { version }),
    id: "s1",
    cwd: "/tmp/w",
    timestamp: "2026-12-15T00:00:00.000Z",
  });

const entry = (id: string, parentId: string | null, extra: object = {}) =>
  JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "2026-12-15T00:00:01.000Z",
    ...extra,
  });

async function file(lines: readonly string[]): Promise<string> {
  const path = join(dir, "session.jsonl");
  await writeFile(path, lines.join("\n"));
  return path;
}

describe("readSessionFile", () => {
  it("reads the header and numbers entries from 1, keeping fields it does not name", async () => {
    const path = await file([
      header(3),
      entry("a", null, { message: { role: "user", content: "hi" } }),
      entry("b", "a"),
    ]);

    const read = await readSessionFile(path);

    expect(read.header?.id).toBe("s1");
    expect(read.entries.map((e) => [e.ordinal, e.entry.id])).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
    expect(read.entries[0]?.entry).toMatchObject({ message: { role: "user", content: "hi" } });
  });

  it("skips a torn last line, as a host may be appending while the server reads", async () => {
    const path = await file([header(3), entry("a", null), '{"type":"message","id":"b","par']);

    const read = await readSessionFile(path);

    expect(read.entries.map((e) => e.entry.id)).toEqual(["a"]);
  });

  it("counts a line that is JSON but not an entry, so ordinals stay aligned with pi", async () => {
    const path = await file([header(3), entry("a", null), '{"type":"message"}', entry("c", "a")]);

    const read = await readSessionFile(path);

    expect(read.entries.map((e) => [e.ordinal, e.entry.id])).toEqual([
      [1, "a"],
      [3, "c"],
    ]);
  });

  it("returns no entries for a file pi has not written yet", async () => {
    expect(await readSessionFile(join(dir, "missing.jsonl"))).toEqual({ entries: [] });
  });

  it("refuses an older session file version instead of misreading it", async () => {
    const path = await file([header(), entry("a", null)]);

    await expect(readSessionFile(path)).rejects.toBeInstanceOf(UnsupportedSessionVersion);
  });
});
