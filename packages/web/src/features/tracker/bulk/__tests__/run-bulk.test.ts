import { describe, expect, it } from "vitest";
import { bulkFailureMessage, runBulk } from "../run-bulk";

const row = (id: string) => ({ id, title: `Seed ${id}` });

describe("runBulk (SP-22)", () => {
  it("calls one seed at a time, keeps going past a failure, and skips no-op seeds", async () => {
    const order: string[] = [];
    let inFlight = 0;
    const outcome = await runBulk([row("a"), row("b"), row("c"), row("d")], (r) => {
      if (r.id === "c") return null;
      return (async () => {
        inFlight += 1;
        expect(inFlight).toBe(1);
        order.push(r.id);
        await Promise.resolve();
        inFlight -= 1;
        if (r.id === "b") throw new Error("nope");
      })();
    });
    expect(order).toEqual(["a", "b", "d"]);
    expect(outcome.done).toEqual(["a", "c", "d"]);
    expect(outcome.failed.map((r) => r.id)).toEqual(["b"]);
  });
});

describe("bulkFailureMessage", () => {
  it("names one, two, three, and the rest as a count", () => {
    expect(bulkFailureMessage("close", [row("a")])).toBe("Couldn't close Seed a");
    expect(bulkFailureMessage("close", [row("a"), row("b")])).toBe(
      "Couldn't close Seed a and Seed b",
    );
    expect(bulkFailureMessage("close", [row("a"), row("b"), row("c")])).toBe(
      "Couldn't close Seed a, Seed b and Seed c",
    );
    expect(bulkFailureMessage("close", [row("a"), row("b"), row("c"), row("d")])).toBe(
      "Couldn't close Seed a, Seed b, Seed c and 1 more",
    );
  });
});
