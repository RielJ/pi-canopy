import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Migration, MigrationError, openStore, type Store } from "../store";

function tableNames(store: Store): string[] {
  return store.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row["name"]));
}

function appliedIds(store: Store): number[] {
  return store.db
    .prepare("SELECT id FROM schema_migrations ORDER BY id")
    .all()
    .map((row) => Number(row["id"]));
}

describe("openStore", () => {
  let dir: string;
  let path: string;
  const open: Store[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "core-store-"));
    path = join(dir, "canopy.sqlite");
  });
  afterEach(async () => {
    for (const store of open.splice(0)) store.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function openTracked(migrations?: readonly Migration[]): Promise<Store> {
    const store = await openStore({ path, ...(migrations === undefined ? {} : { migrations }) });
    open.push(store);
    return store;
  }

  const widgets: Migration = {
    id: 1,
    name: "widgets",
    up: (db) => db.exec("CREATE TABLE widgets (id INTEGER PRIMARY KEY, label TEXT NOT NULL)"),
  };
  const gadgets: Migration = {
    id: 2,
    name: "gadgets",
    up: (db) => db.exec("CREATE TABLE gadgets (id INTEGER PRIMARY KEY)"),
  };

  it("opens fresh: a private file with only the migrations table", async () => {
    const store = await openTracked([]);
    expect(tableNames(store)).toEqual(["schema_migrations"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("applies pending migrations in order and records them", async () => {
    const store = await openTracked([gadgets, widgets].toSorted((a, b) => a.id - b.id));
    expect(tableNames(store)).toEqual(["gadgets", "schema_migrations", "widgets"]);
    expect(appliedIds(store)).toEqual([1, 2]);
  });

  it("reopens without running an applied migration again, and runs only the new one", async () => {
    const ran: number[] = [];
    const tracking = (migration: Migration): Migration => ({
      ...migration,
      up: (db) => {
        ran.push(migration.id);
        migration.up(db);
      },
    });
    (await openTracked([tracking(widgets)])).close();
    expect(ran).toEqual([1]);
    const again = await openTracked([tracking(widgets), tracking(gadgets)]);
    expect(ran).toEqual([1, 2]);
    expect(appliedIds(again)).toEqual([1, 2]);
  });

  it("rolls a failing migration back, keeps the earlier ones, and fails the open", async () => {
    const failing: Migration = {
      id: 2,
      name: "half-done",
      up: (db) => {
        db.exec("CREATE TABLE half_done (id INTEGER PRIMARY KEY)");
        throw new Error("boom");
      },
    };
    await expect(openStore({ path, migrations: [widgets, failing] })).rejects.toThrow(
      /migration 2 \(half-done\) failed/,
    );
    const store = await openTracked([widgets]);
    expect(tableNames(store)).toEqual(["schema_migrations", "widgets"]);
    expect(appliedIds(store)).toEqual([1]);
  });

  it("refuses a database written by a newer build", async () => {
    (await openTracked([widgets, gadgets])).close();
    await expect(openStore({ path, migrations: [widgets] })).rejects.toThrow(MigrationError);
  });

  it("rejects migration ids that are not strictly increasing", async () => {
    await expect(openStore({ path, migrations: [gadgets, widgets] })).rejects.toThrow(
      /must have an id above 2/,
    );
  });

  describe("transaction", () => {
    it("commits what fn wrote and returns its result", async () => {
      const store = await openTracked([widgets]);
      const result = store.transaction((db) => {
        db.prepare("INSERT INTO widgets (label) VALUES (?)").run("a");
        return "done";
      });
      expect(result).toBe("done");
      expect(store.db.prepare("SELECT label FROM widgets").all()).toEqual([{ label: "a" }]);
    });

    it("rolls everything back when fn throws, and rethrows", async () => {
      const store = await openTracked([widgets]);
      expect(() =>
        store.transaction((db) => {
          db.prepare("INSERT INTO widgets (label) VALUES (?)").run("a");
          throw new Error("nope");
        }),
      ).toThrow("nope");
      expect(store.db.prepare("SELECT count(*) AS n FROM widgets").get()).toEqual({ n: 0 });
    });

    it("rolls back only the inner writes when a nested call throws and the outer catches", async () => {
      const store = await openTracked([widgets]);
      store.transaction((db) => {
        db.prepare("INSERT INTO widgets (label) VALUES (?)").run("outer");
        try {
          store.transaction((inner) => {
            inner.prepare("INSERT INTO widgets (label) VALUES (?)").run("inner");
            throw new Error("inner failed");
          });
        } catch {
          // The outer transaction carries on.
        }
      });
      expect(store.db.prepare("SELECT label FROM widgets").all()).toEqual([{ label: "outer" }]);
    });
  });
});
