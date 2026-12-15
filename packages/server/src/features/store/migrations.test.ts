import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { applyMigrations, MIGRATIONS, type Migration, MigrationError } from "./migrations";

function version(db: DatabaseSync): unknown {
  return db.prepare("PRAGMA user_version").get()?.["user_version"];
}

function tables(db: DatabaseSync): unknown[] {
  return db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row["name"]);
}

describe("applyMigrations", () => {
  it("brings a fresh database to the last version, then re-running applies nothing", () => {
    const db = new DatabaseSync(":memory:");
    expect(applyMigrations(db)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(version(db)).toBe(MIGRATIONS.length);
    const before = tables(db);

    expect(applyMigrations(db)).toEqual([]);
    expect(tables(db)).toEqual(before);
    expect(version(db)).toBe(MIGRATIONS.length);
  });

  it("applies only the migrations after the stored version", () => {
    const db = new DatabaseSync(":memory:");
    const ran: number[] = [];
    const steps: Migration[] = [1, 2, 3].map((v) => ({
      version: v,
      name: `m${v}`,
      up: () => ran.push(v),
    }));
    applyMigrations(db, steps.slice(0, 1));
    applyMigrations(db, steps);
    expect(ran).toEqual([1, 2, 3]);
  });

  it("rolls a failing migration back whole and keeps the earlier version", () => {
    const db = new DatabaseSync(":memory:");
    const steps: Migration[] = [
      { version: 1, name: "ok", up: (d) => d.exec("CREATE TABLE a (x INTEGER)") },
      {
        version: 2,
        name: "breaks",
        up: (d) => {
          d.exec("CREATE TABLE b (x INTEGER)");
          throw new Error("boom");
        },
      },
    ];
    expect(() => applyMigrations(db, steps)).toThrow(MigrationError);
    expect(version(db)).toBe(1);
    expect(tables(db)).toEqual(["a"]);
  });

  it("refuses a database newer than this build", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    expect(() => applyMigrations(db)).toThrow(/newer than this build/);
  });

  it("refuses migrations out of order", () => {
    const db = new DatabaseSync(":memory:");
    const steps: Migration[] = [{ version: 2, name: "skip", up: () => {} }];
    expect(() => applyMigrations(db, steps)).toThrow(/expected 1/);
  });
});
