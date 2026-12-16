import { describe, expect, it } from "vitest";
import { needsReload, staleMockWorkers } from "../worker-guard";

const ours = "https://canopy.rielj.xyz/demo/mockServiceWorker.js";

describe("staleMockWorkers", () => {
  it("picks a mock worker left at the old root scope, and keeps ours and unrelated workers", () => {
    const registrations = [
      {
        scope: "https://canopy.rielj.xyz/",
        scriptURL: "https://canopy.rielj.xyz/mockServiceWorker.js",
      },
      { scope: "https://canopy.rielj.xyz/demo/", scriptURL: ours },
      { scope: "https://canopy.rielj.xyz/app/", scriptURL: "https://canopy.rielj.xyz/app/sw.js" },
    ];
    expect(staleMockWorkers(registrations, ours).map((r) => r.scope)).toEqual([
      "https://canopy.rielj.xyz/",
    ]);
  });

  it("ignores a registration with no worker script yet", () => {
    expect(
      staleMockWorkers([{ scope: "https://canopy.rielj.xyz/", scriptURL: undefined }], ours),
    ).toEqual([]);
  });
});

describe("needsReload", () => {
  it("reloads once when the page is controlled by no worker or another worker", () => {
    expect(needsReload({ controllerURL: undefined, workerURL: ours, reloadedOnce: false })).toBe(
      true,
    );
    expect(
      needsReload({
        controllerURL: "https://canopy.rielj.xyz/mockServiceWorker.js",
        workerURL: ours,
        reloadedOnce: false,
      }),
    ).toBe(true);
  });

  it("does not reload when our worker controls the page, or after one reload already", () => {
    expect(needsReload({ controllerURL: ours, workerURL: ours, reloadedOnce: false })).toBe(false);
    expect(needsReload({ controllerURL: undefined, workerURL: ours, reloadedOnce: true })).toBe(
      false,
    );
  });
});
