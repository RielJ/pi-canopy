import type { toolCall } from "@/lib/durable/testing/scripted-provider";

/** The `propose_threads` call of propose-crash.test.ts: "Core" with "Left" and "Right" under it. */
export const PROPOSE_CRASH_ARGS: Parameters<typeof toolCall>[1] = {
  threads: [
    { title: "Core", brief: "the shared part", mode: "discuss", key: "core" },
    {
      title: "Left",
      brief: "left side",
      mode: "build",
      owns: ["left"],
      accept: ["pnpm test"],
      parent: { kind: "branch", key: "core" },
    },
    {
      title: "Right",
      brief: "right side",
      mode: "build",
      owns: ["right"],
      accept: ["pnpm test"],
      parent: { kind: "branch", key: "core" },
    },
  ],
};
