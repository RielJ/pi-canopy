import { pino } from "pino";
import { expect, it } from "vitest";
import { gracefulShutdown } from "../graceful-shutdown";

it("handles SIGTERM but leaves SIGUSR2 to the restart handler", () => {
  const before = {
    term: process.listenerCount("SIGTERM"),
    usr2: process.listenerCount("SIGUSR2"),
  };
  const grace = gracefulShutdown({ log: pino({ level: "silent" }) }, async () => {});
  try {
    expect(process.listenerCount("SIGTERM")).toBe(before.term + 1);
    expect(process.listenerCount("SIGUSR2")).toBe(before.usr2);
  } finally {
    grace.uninstall();
  }
});
