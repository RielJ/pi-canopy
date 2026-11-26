import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadExtensionAt } from "./record";

const fixtures = join(import.meta.dirname, "..", "testing", "fixtures");

describe("bindRuntimeActions", () => {
  it("lets a session_start handler call pi.getAllTools, setActiveTools and setSessionName", async () => {
    const loaded = await loadExtensionAt(join(fixtures, "actions.js"));
    expect(loaded.error).toBeUndefined();
    const [extension] = loaded.extensions;
    if (extension === undefined) throw new Error("fixture did not load");

    const [handler] = extension.handlers.get("session_start") ?? [];
    if (handler === undefined) throw new Error("fixture has no session_start handler");
    expect(await handler({ type: "session_start", reason: "startup" }, {})).toEqual({
      all: ["fixture_actions", "fixture_hidden"],
      active: ["fixture_actions"],
      name: "fixture",
    });
  });
});
