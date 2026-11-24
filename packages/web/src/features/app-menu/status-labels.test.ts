import { describe, expect, it } from "vitest";
import { modelText, queueText, runsValue, serverValue } from "./status-labels";
import { switchTarget } from "./switch-target";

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
    expect(queueText({ queued: 1, globalRunning: 2, globalCap: 3 })).toBe("1 queued · 2/3");
  });

  it("shows the model id, or the global default", () => {
    expect(modelText({ provider: "anthropic", id: "claude-opus" })).toBe("claude-opus");
    expect(modelText(undefined)).toBe("Global default");
  });
});

describe("switchTarget", () => {
  it.each([
    ["/p/a", "/p/$projectId"],
    ["/p/a/r/root-1", "/p/$projectId"],
    ["/p/a/r/root-1/t/t-1", "/p/$projectId/chats"],
    ["/p/a/chats", "/p/$projectId/chats"],
    ["/p/a/next", "/p/$projectId/next"],
    ["/p/a/tracker", "/p/$projectId/tracker"],
    ["/p/a/improve/t/t-1", "/p/$projectId/improve"],
    ["/p/a/settings", "/p/$projectId/settings"],
  ])("keeps %s on %s", (pathname, target) => {
    expect(switchTarget(pathname)).toBe(target);
  });
});
