import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadExtensionAt } from "../recorder/record";
import { createFreshLoader, isNativeEsm } from "./fresh-load";

const fixtures = join(import.meta.dirname, "fixtures");
const lifecycle = join(fixtures, "lifecycle.js");

/** How many factory runs each module copy of `fixtures/lifecycle.js` saw, one entry per run. */
const loads = (): number[] =>
  z.array(z.number()).parse(Reflect.get(globalThis, "__lifecycleLoads") ?? []);

async function ok(loaded: Promise<Awaited<ReturnType<typeof loadExtensionAt>>>): Promise<void> {
  const { error } = await loaded;
  if (error !== undefined) throw new Error(error);
}

beforeEach(() => {
  Reflect.set(globalThis, "__lifecycleLoads", []);
});

describe("createFreshLoader", () => {
  it("pi's loader alone shares a native ESM module between loads", async () => {
    await ok(loadExtensionAt(lifecycle));
    await ok(loadExtensionAt(lifecycle));
    const [first, second] = loads();
    expect(second).toBe((first ?? 0) + 1);
  });

  it("evaluates a native ESM file again on every load", async () => {
    const loader = createFreshLoader();
    try {
      await ok(loader.load(lifecycle));
      await ok(loader.load(lifecycle));
      expect(loads()).toEqual([1, 1]);
    } finally {
      await loader.close();
    }
  });

  it("evaluates a folder extension's entry again on every load after the first", async () => {
    const loader = createFreshLoader();
    const pkg = join(fixtures, "lifecycle-pkg");
    try {
      await ok(loader.load(pkg));
      Reflect.set(globalThis, "__lifecycleLoads", []);
      await ok(loader.load(pkg));
      await ok(loader.load(pkg));
      expect(loads()).toEqual([1, 1]);
    } finally {
      await loader.close();
    }
  });

  it("tells native ESM files from files jiti transpiles", async () => {
    expect(await isNativeEsm(lifecycle)).toBe(true);
    expect(await isNativeEsm(join(fixtures, "x.mjs"))).toBe(true);
    expect(await isNativeEsm(join(fixtures, "x.ts"))).toBe(false);
    expect(await isNativeEsm(join(fixtures, "x.cjs"))).toBe(false);
  });
});
