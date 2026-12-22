import { RESTART_EXIT_CODE } from "@pi-canopy/shared/installs/install";
import { describe, expect, it } from "vitest";
import { createRestartTrigger } from "../restart-trigger";

function recorder() {
  const events: string[] = [];
  const trigger = createRestartTrigger({ exit: (code) => events.push(`exit ${code}`) });
  return { events, trigger };
}

describe("createRestartTrigger", () => {
  it("runs the attached shutdown once and exits 75 after close", () => {
    const { events, trigger } = recorder();
    trigger.attach(() => events.push("shutdown"));

    expect(trigger.request()).toBe(true);
    expect(trigger.request()).toBe(false);
    trigger.shuttingDown();
    expect(events).toEqual(["shutdown"]);
    trigger.afterClose();

    expect(events).toEqual(["shutdown", `exit ${RESTART_EXIT_CODE}`]);
    expect(trigger.requested()).toBe(true);
  });

  it("runs the shutdown on attach when a restart was requested before it", () => {
    const { events, trigger } = recorder();
    expect(trigger.request()).toBe(true);
    expect(events).toEqual([]);

    trigger.attach(() => events.push("shutdown"));

    expect(events).toEqual(["shutdown"]);
  });

  it("ignores a restart requested after a signal shutdown began, and does not exit 75", () => {
    const { events, trigger } = recorder();
    trigger.attach(() => events.push("shutdown"));
    trigger.shuttingDown();

    expect(trigger.request()).toBe(false);
    trigger.afterClose();

    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
  });
});
