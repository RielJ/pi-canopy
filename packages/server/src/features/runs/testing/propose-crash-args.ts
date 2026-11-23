import type { toolCall } from "@/lib/durable/testing/scripted-provider";

/** The `propose_threads` call of propose-crash.test.ts: "Core" first, the others depend on it. */
export const PROPOSE_CRASH_ARGS: Parameters<typeof toolCall>[1] = {
  threads: [
    { title: "Core", brief: "the shared part", mode: "discuss" },
    { title: "Left", brief: "left side", mode: "discuss", dependsOnTitles: ["Core"] },
    { title: "Right", brief: "right side", mode: "discuss", dependsOnTitles: ["Core"] },
  ],
};
