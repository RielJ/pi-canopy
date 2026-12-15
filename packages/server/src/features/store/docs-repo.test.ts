import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { StoreChange } from "./change-emitter";
import { createDocsRepo, type DocSpec, DocInvalid, DocVersionConflict } from "./docs-repo";
import { IN_MEMORY, openStore, type Store } from "./open-store";

const Note: DocSpec<{ text: string }> = {
  kind: "canopy.test.note",
  schema: z.object({ text: z.string().min(1) }),
};
const at = { scope: "tree_1", key: "n1" };

const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

async function setup() {
  const store = await openStore({ path: IN_MEMORY, onListenerError: () => {} });
  opened.push(store);
  let clock = 1000;
  const docs = createDocsRepo({ db: store.db, now: () => clock++ });
  const heard: StoreChange[][] = [];
  store.subscribe((changes) => heard.push([...changes]));
  return { store, docs, heard };
}

describe("DocsRepo", () => {
  it("creates, reads, updates and removes a document with rising versions", async () => {
    const { store, docs, heard } = await setup();
    expect(docs.read(Note, at)).toBeNull();

    const v1 = store.transaction((tx) =>
      docs.write(tx, Note, at, { value: { text: "a" }, expectedVersion: null }),
    );
    expect(v1).toBe(1);
    expect(docs.read(Note, at)).toEqual({
      key: "n1",
      value: { text: "a" },
      version: 1,
      updatedAt: 1000,
    });

    const v2 = store.transaction((tx) =>
      docs.write(tx, Note, at, { value: { text: "b" }, expectedVersion: 1 }),
    );
    expect(v2).toBe(2);
    expect(docs.read(Note, at)?.value).toEqual({ text: "b" });

    store.transaction((tx) => docs.remove(tx, Note, at, { expectedVersion: 2 }));
    expect(docs.read(Note, at)).toBeNull();

    const key = "canopy.test.note/tree_1/n1";
    expect(heard).toEqual([
      [{ table: "docs", key, op: "insert" }],
      [{ table: "docs", key, op: "update" }],
      [{ table: "docs", key, op: "delete" }],
    ]);
  });

  it("a version conflict throws, keeps the stored document and emits nothing", async () => {
    const { store, docs, heard } = await setup();
    store.transaction((tx) =>
      docs.write(tx, Note, at, { value: { text: "a" }, expectedVersion: null }),
    );
    heard.length = 0;

    expect(() =>
      store.transaction((tx) =>
        docs.write(tx, Note, at, { value: { text: "stale" }, expectedVersion: null }),
      ),
    ).toThrow(DocVersionConflict);
    expect(() =>
      store.transaction((tx) =>
        docs.write(tx, Note, at, { value: { text: "stale" }, expectedVersion: 7 }),
      ),
    ).toThrow(/expected version 7, found 1/);
    expect(() =>
      store.transaction((tx) => docs.remove(tx, Note, at, { expectedVersion: 2 })),
    ).toThrow(DocVersionConflict);

    expect(docs.read(Note, at)).toMatchObject({ value: { text: "a" }, version: 1 });
    expect(heard).toEqual([]);
  });

  it("rejects a value that fails the schema without writing", async () => {
    const { store, docs } = await setup();
    expect(() =>
      store.transaction((tx) =>
        docs.write(tx, Note, at, { value: { text: "" }, expectedVersion: null }),
      ),
    ).toThrow(DocInvalid);
    expect(docs.read(Note, at)).toBeNull();
  });

  it("refuses to hand back a stored row that no longer fits the schema", async () => {
    const { store, docs } = await setup();
    store.db
      .prepare("INSERT INTO docs VALUES (?, ?, ?, 1, ?, 0)")
      .run(Note.kind, at.scope, at.key, JSON.stringify({ text: 3 }));
    expect(() => docs.read(Note, at)).toThrow(DocInvalid);
  });

  it("lists one kind in one scope, by key", async () => {
    const { store, docs } = await setup();
    const Other: DocSpec<{ text: string }> = { ...Note, kind: "canopy.test.other" };
    store.transaction((tx) => {
      docs.write(
        tx,
        Note,
        { scope: "tree_1", key: "b" },
        { value: { text: "b" }, expectedVersion: null },
      );
      docs.write(
        tx,
        Note,
        { scope: "tree_1", key: "a" },
        { value: { text: "a" }, expectedVersion: null },
      );
      docs.write(
        tx,
        Note,
        { scope: "tree_2", key: "c" },
        { value: { text: "c" }, expectedVersion: null },
      );
      docs.write(
        tx,
        Other,
        { scope: "tree_1", key: "d" },
        { value: { text: "d" }, expectedVersion: null },
      );
    });
    expect(docs.list(Note, "tree_1").map((doc) => doc.key)).toEqual(["a", "b"]);
  });
});
