// Test fixture: a pi extension that counts how often its module is evaluated. pi loads it through
// jiti with `moduleCache: false`, so each evaluation means pi's extension cache missed.
const previous: unknown = Reflect.get(globalThis, "canopyFixtureEvaluations");
Reflect.set(
  globalThis,
  "canopyFixtureEvaluations",
  (typeof previous === "number" ? previous : 0) + 1,
);

export default function countingExtension(): void {}
