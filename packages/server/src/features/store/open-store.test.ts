import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StoreChange } from "./change-emitter";
import { IN_MEMORY, openStore, type Store } from "./open-store";

const opened: Store[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of opened.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function memoryStore(onListenerError: (error: unknown) => void = () => {}) {
  const store = await openStore({ path: IN_MEMORY, onListenerError });
  opened.push(store);
  store.db.exec("CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)");
  const heard: StoreChange[][] = [];
  store.subscribe((changes) => heard.push([...changes]));
  return { store, heard };
}

function put(store: Store, k: string, v: number): void {
  store.transaction((tx) => {
    tx.db.prepare("INSERT OR REPLACE INTO t (k, v) VALUES (?, ?)").run(k, v);
    tx.changed({ table: "t", key: k, op: "insert" });
  });
}

function rows(store: Store): unknown[] {
  return store.db.prepare("SELECT k, v FROM t ORDER BY k").all();
}

describe("openStore", () => {
  it("creates a fresh owner-only WAL database with foreign keys on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canopy-store-"));
    dirs.push(dir);
    const path = join(dir, "canopy.sqlite");
    const store = await openStore({ path, onListenerError: () => {} });
    opened.push(store);

    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(store.db.prepare("PRAGMA journal_mode").get()?.["journal_mode"]).toBe("wal");
    expect(store.db.prepare("PRAGMA foreign_keys").get()?.["foreign_keys"]).toBe(1);
  });

  it("reopens an existing database without re-running migrations", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canopy-store-"));
    dirs.push(dir);
    const path = join(dir, "canopy.sqlite");
    let runs = 0;
    const migrations = [{ version: 1, name: "count", up: () => void (runs += 1) }];
    (await openStore({ path, onListenerError: () => {}, migrations })).close();
    const again = await openStore({ path, onListenerError: () => {}, migrations });
    opened.push(again);
    expect(runs).toBe(1);
  });
});

describe("Store.transaction", () => {
  it("tells listeners once per commit, after the rows are visible", async () => {
    const { store } = await memoryStore();
    const seen: unknown[] = [];
    store.subscribe(() => seen.push(rows(store)));
    put(store, "a", 1);
    expect(seen).toEqual([[{ k: "a", v: 1 }]]);
  });

  it("batches every change in one transaction", async () => {
    const { store, heard } = await memoryStore();
    store.transaction(() => {
      put(store, "a", 1);
      put(store, "b", 2);
    });
    expect(heard).toEqual([
      [
        { table: "t", key: "a", op: "insert" },
        { table: "t", key: "b", op: "insert" },
      ],
    ]);
  });

  it("a rollback keeps no rows and emits nothing", async () => {
    const { store, heard } = await memoryStore();
    expect(() =>
      store.transaction((tx) => {
        tx.db.prepare("INSERT INTO t (k, v) VALUES ('a', 1)").run();
        tx.changed({ table: "t", key: "a", op: "insert" });
        throw new Error("abort");
      }),
    ).toThrow("abort");
    expect(rows(store)).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("a nested failure rolls back only its own writes and changes", async () => {
    const { store, heard } = await memoryStore();
    store.transaction(() => {
      put(store, "a", 1);
      expect(() =>
        store.transaction(() => {
          put(store, "b", 2);
          throw new Error("inner");
        }),
      ).toThrow("inner");
    });
    expect(rows(store)).toEqual([{ k: "a", v: 1 }]);
    expect(heard).toEqual([[{ table: "t", key: "a", op: "insert" }]]);
  });

  it("rejects an async body and rolls it back", async () => {
    const { store, heard } = await memoryStore();
    expect(() =>
      store.transaction(async (tx) => {
        tx.db.prepare("INSERT INTO t (k, v) VALUES ('a', 1)").run();
        tx.changed({ table: "t", key: "a", op: "insert" });
      }),
    ).toThrow(/must be synchronous/);
    expect(rows(store)).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("a listener that throws is reported and the others still hear", async () => {
    const errors: unknown[] = [];
    const { store, heard } = await memoryStore((error) => errors.push(error));
    store.subscribe(() => {
      throw new Error("listener");
    });
    const later: number[] = [];
    store.subscribe((changes) => later.push(changes.length));
    put(store, "a", 1);
    expect(errors).toHaveLength(1);
    expect(heard).toHaveLength(1);
    expect(later).toEqual([1]);
  });

  it("refuses a change recorded outside a transaction", async () => {
    const { store } = await memoryStore();
    let escaped: Parameters<Parameters<Store["transaction"]>[0]>[0] | undefined;
    store.transaction((tx) => {
      escaped = tx;
    });
    expect(() => escaped?.changed({ table: "t", key: "a", op: "insert" })).toThrow(
      /outside a transaction/,
    );
  });
});
