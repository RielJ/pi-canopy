import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FREE_PIN_TRIES, openPinStore, type PinStore, pinWaitMs } from "../pin-store";

const PIN = "246810";
const WRONG = "111111";

let database: DatabaseSync;
let clock: number;
let pins: PinStore;

beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  clock = 1_000_000;
  pins = openPinStore({ database, now: () => clock });
  await pins.set(PIN);
});
afterEach(() => database.close());

async function useUpFreeTries(): Promise<void> {
  for (let i = 0; i < FREE_PIN_TRIES; i++) await pins.check(WRONG);
}

describe("pinWaitMs", () => {
  it("is free at first, then doubles from 30 seconds up to 15 minutes", () => {
    const seconds = [1, 4, 5, 6, 7, 9, 10, 500].map((failures) => pinWaitMs(failures) / 1000);
    expect(seconds).toEqual([0, 0, 30, 60, 120, 480, 900, 900]);
  });
});

describe("openPinStore", () => {
  it("stores no readable PIN", () => {
    expect(JSON.stringify(database.prepare("SELECT * FROM sign_in_pin").all())).not.toContain(PIN);
  });

  it("refuses even the right PIN while locked, and takes it once the wait is over", async () => {
    await useUpFreeTries();
    expect(await pins.check(PIN)).toEqual({ kind: "locked", waitMs: 30_000 });
    clock += 30_000;
    expect(await pins.check(PIN)).toEqual({ kind: "ok" });
    expect(await pins.check(WRONG)).toEqual({ kind: "wrong", waitMs: 0 });
  });

  it("checks no more than the free tries when many arrive at once", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => pins.check(WRONG)));
    expect(results.filter((result) => result.kind === "wrong")).toHaveLength(FREE_PIN_TRIES);
    expect(results.filter((result) => result.kind === "locked")).toHaveLength(20 - FREE_PIN_TRIES);
  });

  it("keeps the lock over a restart, and a new PIN ends it", async () => {
    await useUpFreeTries();
    const restarted = openPinStore({ database, now: () => clock });
    expect((await restarted.check(PIN)).kind).toBe("locked");
    await restarted.set("135791");
    expect(await restarted.check("135791")).toEqual({ kind: "ok" });
  });
});
