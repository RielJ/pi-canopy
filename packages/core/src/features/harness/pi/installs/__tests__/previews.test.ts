import type { SkillPreview } from "@pi-canopy/shared/installs/install";
import { describe, expect, it } from "vitest";
import type { Staged } from "../installer";
import { createPreviewStore, type PreviewEntry } from "../previews";

function entry(onDispose: () => void): PreviewEntry {
  const staged: Staged<SkillPreview> = {
    preview: {
      harness: "pi",
      kind: "skill",
      previewId: "p1",
      source: "owner/repo",
      commit: "abc",
      target: { scope: "global" },
      items: [],
      expiresAt: 0,
    },
    dispose: async () => onDispose(),
  };
  return {
    type: "skill",
    staged,
    target: { scope: "global" },
    resolved: { scope: "global", piDir: "/h/.pi/agent", skillsDir: "/h/.pi/agent/skills" },
  };
}

describe("createPreviewStore", () => {
  it("finds a live entry, disposes on release, and reports missing after", async () => {
    let disposed = 0;
    const store = createPreviewStore({ now: () => 0 });
    store.add({ id: "p1", entry: entry(() => disposed++), expiresAt: 1000 });
    expect((await store.get("p1")).kind).toBe("found");
    await store.release("p1");
    expect(disposed).toBe(1);
    expect((await store.get("p1")).kind).toBe("missing");
  });

  it("reports an expired entry and disposes it", async () => {
    let now = 0;
    let disposed = 0;
    const store = createPreviewStore({ now: () => now });
    store.add({ id: "p1", entry: entry(() => disposed++), expiresAt: 100 });
    now = 100;
    expect((await store.get("p1")).kind).toBe("expired");
    expect(disposed).toBe(1);
    expect(store.size()).toBe(0);
  });

  it("disposes everything on close", async () => {
    let disposed = 0;
    const store = createPreviewStore({ now: () => 0 });
    store.add({ id: "a", entry: entry(() => disposed++), expiresAt: 1000 });
    store.add({ id: "b", entry: entry(() => disposed++), expiresAt: 1000 });
    await store.close();
    expect(disposed).toBe(2);
    expect(store.size()).toBe(0);
  });

  it("disposes on its own timer at expiry", async () => {
    let disposed = 0;
    const store = createPreviewStore();
    store.add({ id: "a", entry: entry(() => disposed++), expiresAt: Date.now() + 5 });
    await new Promise((done) => setTimeout(done, 30));
    expect(disposed).toBe(1);
  });
});
