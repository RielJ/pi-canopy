/** What a node changed, read from real snapshots of a repository its turns write to. */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ChangesScope, FileChange } from "@pi-canopy/shared/changes/changes";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TurnIdSchema } from "@/features/harness/port/ids";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createShadowRepo, type ShadowRepo, type TreeSnapshot } from "../../snapshots/shadow-repo";
import type { Landing, TurnSnapshots } from "../../snapshots/turn-snapshots";
import { readNodeChanges } from "../node-changes";

let dir: string;
let repo: TempRepo;
let shadow: ShadowRepo;
let recorded: TurnSnapshots[];
let landings: Landing[];
let refs = 0;
beforeEach(async () => {
  dir = await tempDir("pi-canopy-changes-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "one\ntwo\n");
  await repo.write("gone.txt", "gone\n");
  repo.commit("first");
  shadow = createShadowRepo({ dataDir: join(dir, "data") });
  recorded = [];
  landings = [];
});
afterEach(() => removeDir(dir));

const take = (): Promise<TreeSnapshot> =>
  shadow.snapshot({ folder: repo.path, ref: `refs/canopy/${(refs += 1)}` });

/** A turn that does `work`. */
async function turn(work: () => Promise<unknown>, fields: Partial<TurnSnapshots> = {}) {
  const before = await take();
  await work();
  recorded.push({
    turn: recorded.length + 1,
    turnId: TurnIdSchema.parse(`t${recorded.length + 1}`),
    before,
    after: await take(),
    isPartial: false,
    isRunning: false,
    startedAt: 0,
    ...fields,
  });
}

const changes = async (scope: ChangesScope = { kind: "all" }, live?: TreeSnapshot) =>
  readNodeChanges({
    gitDir: await shadow.gitDirOf(repo.path),
    recorded,
    landings,
    live,
    scope,
  });

/** What canopy does when a child is done: its commit moves the node's clean folder forward. */
async function land(work: () => Promise<unknown>): Promise<void> {
  const from = repo.git("rev-parse", "HEAD").trim();
  repo.git("switch", "--quiet", "-c", "child");
  await work();
  const to = repo.commit("child");
  repo.git("switch", "--quiet", "main");
  repo.git("merge", "--ff-only", "--quiet", to);
  repo.git("branch", "--delete", "child");
  landings.push({ from, to });
}

const SIGN = { context: " ", add: "+", remove: "-" };
const print = (files: readonly FileChange[]) =>
  files.map(({ path, change, hunks }) => [
    `${change} ${path}`,
    ...hunks.flatMap((hunk) => hunk.lines.map(({ kind, text }) => `${SIGN[kind]}${text}`)),
  ]);

describe("node changes", () => {
  it("shows all turns together, and one turn alone", async () => {
    await turn(async () => {
      await repo.write("a.txt", "one\nTWO\n");
      await repo.write("dir/né w.txt", "new\n");
      await repo.write("undone.txt", "x\n");
    });
    await turn(async () => {
      await rm(join(repo.path, "gone.txt"));
      await rm(join(repo.path, "undone.txt"));
    });
    const all = await changes();
    expect(all.turns).toEqual([
      { turn: 1, recorded: "full" },
      { turn: 2, recorded: "full" },
    ]);
    expect(print(all.files)).toEqual([
      ["modified a.txt", " one", "-two", "+TWO"],
      ["added dir/né w.txt", "+new"],
      ["deleted gone.txt", "-gone"],
    ]);
    expect(print((await changes({ kind: "turn", turn: 2 })).files)).toEqual([
      ["deleted gone.txt", "-gone"],
      ["deleted undone.txt", "-x"],
    ]);
    expect((await changes({ kind: "turn", turn: 9 })).files).toEqual([]);
  });

  it("leaves out what someone else changed between the turns", async () => {
    await turn(() => repo.write("a.txt", "one\ntwo\nmine\n"));
    await repo.write("a.txt", "one\ntwo\nmine\nhand\n");
    await repo.write("other.txt", "hand\n");
    await turn(() => repo.write("a.txt", "one\ntwo\nmine\nhand\nlast\n"));
    expect(print((await changes()).files)).toEqual([
      ["modified a.txt", " one", " two", "+mine", " hand", "+last"],
    ]);
  });

  it("leaves out what a child landed during a turn", async () => {
    const own: string[] = [];
    await turn(async () => {
      await repo.write("a.txt", "one\ntwo\nmine\n");
      own.push(repo.commit("before").slice(0, 7));
      await land(async () => {
        await repo.write("a.txt", "child\none\ntwo\nmine\n");
        await repo.write("child.txt", "child\n");
      });
      await repo.write("a.txt", "child\none\ntwo\nmine\nlast\n");
      own.push(repo.commit("after").slice(0, 7));
    });
    await turn(() => repo.write("b.txt", "b\n"));
    const all = await changes();
    expect(all.commits).toEqual(own);
    expect(print(all.files)).toEqual([
      ["modified a.txt", " child", " one", " two", "+mine", "+last"],
      ["added b.txt", "+b"],
    ]);
    expect(print((await changes({ kind: "turn", turn: 1 })).files)).toEqual([
      ["modified a.txt", " child", " one", " two", "+mine", "+last"],
    ]);
    expect(all.turns).toEqual([
      { turn: 1, recorded: "full" },
      { turn: 2, recorded: "full" },
    ]);
  });

  it("shows one commit, and marks its lines that a later turn changed", async () => {
    let sha = "";
    await turn(async () => {
      await repo.write("a.txt", "one\nTWO\nthree\n");
      sha = repo.commit("a").slice(0, 7);
      await repo.write("later.txt", "not committed\n");
    });
    await turn(() => repo.write("a.txt", "one\nTWO\n3\n"));
    const all = await changes();
    expect(all.commits).toEqual([sha]);
    expect(all.files.flatMap(({ hunks }) => hunks.map(({ commit }) => commit))).toEqual([
      sha,
      null,
      null,
    ]);
    const { files } = await changes({ kind: "commit", commit: sha });
    expect(print(files)).toEqual([["modified a.txt", " one", "-two", "+TWO", "+three"]]);
    expect(files[0]?.hunks[0]?.lines.at(-1)).toMatchObject({ text: "three", changedInTurn: 2 });
  });

  it("shows a running turn up to now", async () => {
    await turn(() => repo.write("a.txt", "one\n"), { after: null, isRunning: true });
    const { turns, files } = await changes({ kind: "all" }, await take());
    expect(turns).toEqual([{ turn: 1, recorded: "full" }]);
    expect(print(files)).toEqual([["modified a.txt", " one", "-two"]]);
  });

  it("says which turns were recorded partly or not", async () => {
    await turn(() => repo.write("a.txt", "one\n"), { isPartial: true });
    // Its end was not recorded, so it ends where turn 3 starts.
    await turn(() => repo.write("b.txt", "b\n"), { after: null });
    // The snapshot's objects are gone.
    const gone = { tree: "1".repeat(40), head: "2".repeat(40) };
    await turn(() => repo.write("c.txt", "c\n"), { after: gone });
    await turn(() => repo.write("d.txt", "d\n"), { after: null });
    const { turns, files } = await changes();
    expect(turns.map((each) => each.recorded)).toEqual(["partly", "partly", "not", "not"]);
    expect(files.map(({ path }) => path)).toEqual(["a.txt", "b.txt"]);
  });

  it("lists files it cannot show without lines, and never a secret's text", async () => {
    await repo.write(".env", "TOKEN=1\n");
    repo.commit("a committed secret");
    await turn(async () => {
      await repo.write("image.bin", Buffer.from([0, 255, 10]));
      await repo.write("large.txt", "x".repeat(600 * 1024));
      await repo.write("latin.txt", Buffer.from([0xe9, 0x0a]));
      await repo.write("z.txt", "after\n");
      await repo.write(".env", "TOKEN=2\n");
      repo.commit("all");
    });
    expect(print((await changes()).files)).toEqual([
      ["modified .env"],
      ["added image.bin"],
      ["added large.txt"],
      ["added latin.txt", "+\uFFFD"],
      ["added z.txt", "+after"],
    ]);
  });
});
