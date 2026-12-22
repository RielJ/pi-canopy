/** Runs the real command on invented old data in a temp folder. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TSX = join(HERE, "../../packages/core/node_modules/.bin/tsx");
const TIMEOUT_MS = 60_000;
const run = promisify(execFile);

let dir: string;
let fromData: string;
let fromConfig: string;
let to: string;

async function importOldData(...extra: string[]): Promise<string> {
  const args = ["--from-data", fromData, "--from-config", fromConfig, "--to", to, ...extra];
  const { stdout } = await run(TSX, [
    "--tsconfig",
    join(HERE, "tsconfig.json"),
    join(HERE, "import-old-data.ts"),
    ...args,
  ]);
  return stdout;
}

function withDb<T>(file: string, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const target = <T>(use: (db: DatabaseSync) => T): T => withDb(join(to, "canopy.sqlite"), use);

/** Rows of `sql` as JSON values of their first column. */
const jsonColumn = (sql: string): unknown[] =>
  target((db) =>
    db
      .prepare(sql)
      .all()
      .map((row): unknown => JSON.parse(String(Object.values(row)[0]))),
  );

function project(id: string, more: object = {}): object {
  const base = { path: `/repos/${id}`, name: id, baseBranch: "main", createdAt: 1, lastUsedAt: 2 };
  return { id, ...base, ...more };
}

function task(id: string, more: object = {}): object {
  return {
    id,
    projectId: "p1",
    slug: id,
    title: `Title ${id}`,
    body: "",
    kind: "bug",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: 1,
    updatedAt: 1,
    ...more,
  };
}

function writeOldStore({ projects, tasks }: { projects: object[]; tasks: Record<string, object> }) {
  withDb(join(fromData, "harness.sqlite"), (db) => {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT, key_value TEXT, retired_at INTEGER);
      CREATE TABLE document_revisions (
        document_id INTEGER, seq INTEGER, kind TEXT, version INTEGER, content TEXT);
    `);
    let id = 0;
    const put = (kind: string, key: string, value: unknown): void => {
      id += 1;
      db.prepare("INSERT INTO documents VALUES (?, ?, ?, NULL)").run(
        id,
        JSON.stringify(kind),
        JSON.stringify(key),
      );
      const revision = db.prepare("INSERT INTO document_revisions VALUES (?, ?, 'base', 1, ?)");
      revision.run(id, 1, "{}");
      revision.run(id, 2, JSON.stringify(value));
    };
    put("canopy.projects", "", { projects, addRequests: { r1: "p1" } });
    // Index order is creation order; the documents are stored in the reverse one.
    put("canopy.taskIndex", "", { projects: { p1: Object.keys(tasks) }, replays: [] });
    for (const [key, value] of Object.entries(tasks).reverse()) {
      put("canopy.tasks", key, { task: value });
    }
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-import-test-"));
  fromData = join(dir, "old-data");
  fromConfig = join(dir, "old-config");
  to = join(dir, "new-data");
  for (const each of [fromData, to, join(fromConfig, "projects")]) {
    mkdirSync(each, { recursive: true });
  }
  writeOldStore({
    projects: [
      project("p1"),
      project("gone", { removedAt: 9 }),
      project("bad", { path: "relative-SECRET" }),
    ],
    tasks: {
      z1: task("z1", { closed: "done" }),
      a2: task("a2", {
        blockedBy: ["z1"],
        takenBy: "t1",
        threads: ["t0", "t1"],
        filedBy: { kind: "thread", threadId: "t0" },
      }),
      broken: task("broken", { kind: "SECRET" }),
    },
  });
  withDb(join(fromData, "canopy.sqlite"), (db) => {
    db.exec("CREATE TABLE deny_lists (host_class TEXT PRIMARY KEY, entries TEXT)");
    db.prepare("INSERT INTO deny_lists VALUES ('tree', ?)").run(
      JSON.stringify([{ extension: "x", reason: "y", origin: "user" }]),
    );
  });
  writeFileSync(
    join(fromConfig, "config.json"),
    JSON.stringify({
      publicUrl: "https://x",
      splitterModel: "a/b",
      roleModels: { small: "acme/org/tiny" },
      settings: { buildCap: 4, skills: { tdd: true } },
    }),
  );
  writeFileSync(
    join(fromConfig, "projects/p1.json"),
    JSON.stringify({
      name: "stale",
      baseBranch: "stale",
      buildLimit: 3,
      oldField: "SECRET",
      extensions: { "package:npm:a": true },
    }),
  );
  writeFileSync(
    join(fromConfig, "projects/gone.json"),
    JSON.stringify({ name: "gone", baseBranch: "main", driverWaveCap: 7 }),
  );
  const seen = { name: "tdd", description: "", path: "/s/tdd", scope: "global" };
  writeFileSync(join(fromData, "skills-last-seen.json"), JSON.stringify({ p1: { tdd: seen } }));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it(
  "imports projects, settings and tasks, and reports what it left out",
  { timeout: TIMEOUT_MS },
  async () => {
    const before = readdirSync(fromData);
    const output = await importOldData();
    expect(readdirSync(fromData)).toEqual(before);

    expect(output).toContain("projects: 2 imported (1 removed, 2 with settings), 0 already there");
    expect(output).toContain("tasks: 2 imported (1 open, 1 done, 0 dropped), 0 already there");
    // t0 and t1, and the thread that filed a2.
    expect(output).toContain("links to old threads dropped: 3");
    expect(output).toContain("no place in core: config.splitterModel, project.oldField");
    expect(output).toContain("project bad: path: ");
    expect(output).toContain("task broken: kind: ");
    expect(output).not.toContain("SECRET");

    const rows = target((db) =>
      db.prepare("SELECT id, name, base_branch, removed_at FROM projects ORDER BY id").all(),
    );
    expect(rows).toMatchObject([
      { id: "gone", removed_at: 9 },
      { id: "p1", name: "p1", base_branch: "main", removed_at: null },
    ]);
    expect(jsonColumn("SELECT settings FROM projects ORDER BY id")).toMatchObject([
      { harness: "pi", driverWaveCap: 7 },
      { harness: "pi", buildLimit: 3, extensions: { "package:user:npm:a": true } },
    ]);
    expect(jsonColumn("SELECT settings FROM harness_settings")).toEqual([
      {
        smallModel: { provider: "acme", id: "org/tiny" },
        denyLists: { tree: [{ extension: "x", reason: "y", origin: "user" }] },
      },
    ]);
    expect(jsonColumn("SELECT settings FROM global_settings")).toMatchObject([
      { harness: "pi", buildCap: 4, skills: { tdd: "auto" } },
    ]);
    expect(jsonColumn("SELECT data FROM tasks ORDER BY seq")).toMatchObject([
      { id: "z1", closed: "done" },
      { id: "a2", blockedBy: ["z1"], takenBy: null, threads: [], filedBy: { kind: "user" } },
    ]);
    expect(readFileSync(join(to, "skills-last-seen.json"), "utf8")).toContain("/s/tdd");
  },
);

it(
  "keeps what the user changed or deleted since the first run",
  { timeout: TIMEOUT_MS },
  async () => {
    await importOldData();
    target((db) =>
      db.exec(`
      UPDATE projects SET name = 'renamed', settings = '{"buildLimit":9}' WHERE id = 'p1';
      UPDATE global_settings SET settings = '{"buildCap":8}';
      UPDATE tasks SET data = json_set(data, '$.title', 'Edited') WHERE id = 'z1';
      DELETE FROM tasks WHERE id = 'a2';
    `),
    );
    const dump = () =>
      target((db) =>
        ["projects", "global_settings", "tasks", "request_replays"].map((table) =>
          db.prepare(`SELECT * FROM ${table}`).all(),
        ),
      );
    const before = dump();
    const output = await importOldData();
    expect(output).toContain("tasks: 0 imported (0 open, 0 done, 0 dropped), 2 already there");
    expect(dump()).toEqual(before);
  },
);

it("dry run counts against the target and writes nothing", { timeout: TIMEOUT_MS }, async () => {
  expect(await importOldData("--dry-run")).toContain("tasks: 2 imported");
  expect(readdirSync(to)).toEqual([]);

  await importOldData();
  const files = readdirSync(to);
  const bytes = readFileSync(join(to, "canopy.sqlite"));
  expect(await importOldData("--dry-run")).toContain("2 already there");
  expect(readdirSync(to)).toEqual(files);
  expect(readFileSync(join(to, "canopy.sqlite")).equals(bytes)).toBe(true);
});

it(
  "keeps core's project for a folder and gives it the old tasks",
  { timeout: TIMEOUT_MS },
  async () => {
    await importOldData();
    // As if the user had added the folder in core before the first import.
    target((db) =>
      db.exec(`
      DELETE FROM tasks;
      DELETE FROM request_replays;
      UPDATE projects SET id = 'core-id', name = 'mine' WHERE id = 'p1';
    `),
    );
    const output = await importOldData();
    expect(output).toContain("project p1: core already has this folder as project core-id");
    expect(output).toContain("tasks: 2 imported");
    const read = (sql: string) => target((db) => db.prepare(sql).all());
    expect(read("SELECT name FROM projects WHERE id = 'core-id'")).toMatchObject([
      { name: "mine" },
    ]);
    expect(read("SELECT DISTINCT project_id FROM tasks")).toMatchObject([
      { project_id: "core-id" },
    ]);
  },
);

it("a failure halfway leaves no imported record", { timeout: TIMEOUT_MS }, async () => {
  // An empty core database that refuses the second task.
  const real = fromData;
  fromData = join(dir, "empty");
  mkdirSync(fromData);
  writeOldStore({ projects: [], tasks: {} });
  const config = fromConfig;
  fromConfig = join(dir, "no-config");
  await importOldData();
  fromData = real;
  fromConfig = config;
  target((db) =>
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON tasks WHEN NEW.id = 'a2'
      BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`),
  );

  await expect(importOldData()).rejects.toThrow("disk trouble");
  const left = target((db) =>
    ["projects", "global_settings", "tasks", "request_replays"].map(
      (table) => db.prepare(`SELECT * FROM ${table}`).all().length,
    ),
  );
  expect(left).toEqual([0, 0, 0, 0]);
});
