import { describe, expect, it } from "vitest";
import { queueText, runsValue, serverValue } from "../status-labels";
import { switchTarget } from "../switch-target";

describe("status card values", () => {
  it.each([
    ["open", "Connected"],
    ["connecting", "Reconnecting"],
    ["reconnecting", "Reconnecting"],
    ["auth-lost", "Offline"],
    ["failed", "Offline"],
    ["closed", "Offline"],
  ] as const)("shows the %s socket as %s", (status, text) => {
    expect(serverValue(status).text).toBe(text);
  });

  it("counts runs, or says Idle", () => {
    expect(runsValue({ running: 3 })).toEqual({ text: "3 running", tone: "running" });
    expect(runsValue({ running: 0 })).toEqual({ text: "Idle", tone: "neutral" });
  });

  it("shows the queue as queued · running/cap", () => {
    expect(queueText({ queued: 1, buildsRunning: 2, buildLimit: 3 })).toBe("1 queued · 2/3");
    // A limit above the default is shown as is; with no project there is no limit to show.
    expect(queueText({ queued: 0, buildsRunning: 4, buildLimit: 6 })).toBe("0 queued · 4/6");
    expect(queueText({ queued: 0, buildsRunning: 3 })).toBe("0 queued · 3 running");
  });
});

describe("switchTarget", () => {
  it.each([
    ["/p/a", "/p/$projectId"],
    ["/p/a/r/root-1", "/p/$projectId"],
    ["/p/a/r/root-1/t/t-1", "/p/$projectId/terminal"],
    ["/p/a/terminal/all", "/p/$projectId/terminal"],
    ["/p/a/next", "/p/$projectId/next"],
    ["/p/a/tracker", "/p/$projectId"],
    ["/p/a/improve/t/t-1", "/p/$projectId/improve"],
    ["/p/a/settings", "/p/$projectId/settings"],
  ])("keeps %s on %s", (pathname, target) => {
    expect(switchTarget(pathname)).toBe(target);
  });
});
