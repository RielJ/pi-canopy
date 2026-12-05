import { describe, expect, it } from "vitest";
import { taggedThread } from "@/features/runs/processes/node-processes";
import { clearLeftovers, previewProcessEnv, previewProcessKey } from "./leftovers";

describe("previewProcessEnv", () => {
  it("tags a preview so the preview sweep finds it and the node reaper does not", () => {
    const env = Object.entries(previewProcessEnv("abc", "t1"))
      .map(([name, value]) => `${name}=${value}`)
      .join(" ");
    expect(taggedThread(env, previewProcessKey("abc"))).toBe("t1");
    expect(taggedThread(env, "abc")).toBeUndefined();
  });
});

describe("clearLeftovers", () => {
  it("stops the tagged commands and turns off the published ports", async () => {
    const logs: string[] = [];
    const listed: string[] = [];
    const stopped: number[][] = [];
    await clearLeftovers({
      serverKey: "abc",
      unpublishAll: async () => [7431, 7433],
      list: async (key) => {
        listed.push(key);
        return [
          { pid: 11, threadId: "t1" },
          { pid: 12, threadId: "t2" },
        ];
      },
      stop: async (pids) => {
        stopped.push([...pids]);
        return pids.length;
      },
      log: (line) => logs.push(line),
    });
    expect(listed).toEqual(["abc-preview"]);
    expect(stopped).toEqual([[11, 12]]);
    expect(logs).toEqual([
      "turned off 2 leftover preview port(s): 7431, 7433",
      "stopped 2 leftover preview process(es)",
    ]);
  });

  it("does nothing without leftovers or Tailscale", async () => {
    const logs: string[] = [];
    let stops = 0;
    await clearLeftovers({
      serverKey: "abc",
      unpublishAll: null,
      list: async () => [],
      stop: async () => ++stops,
      log: (line) => logs.push(line),
    });
    expect({ logs, stops }).toEqual({ logs: [], stops: 0 });
  });
});
