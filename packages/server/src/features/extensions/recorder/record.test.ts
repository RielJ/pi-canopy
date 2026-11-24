import { cp, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { recordExtension } from "./record";

const fixtures = join(import.meta.dirname, "..", "testing", "fixtures");
const tmp = await mkdtemp(join(tmpdir(), "canopy-record-"));
afterAll(() => rm(tmp, { recursive: true, force: true }));

describe("recordExtension", () => {
  it("classifies a tool plus a tool_call hook as supported", async () => {
    const rec = await recordExtension(join(fixtures, "supported.js"));
    expect(rec).toEqual({
      level: "supported",
      tools: ["fixture_count"],
      events: ["tool_call"],
      skipped: [],
    });
  });

  it("classifies registerCommand as partial and lists the skipped call", async () => {
    const rec = await recordExtension(join(fixtures, "partial.js"));
    expect(rec.level).toBe("partial");
    expect(rec.skipped).toEqual(["registerCommand(deploy)"]);
  });

  it("classifies a throwing factory as unsupported with its error", async () => {
    const rec = await recordExtension(join(fixtures, "unsupported.js"));
    expect(rec.level).toBe("unsupported");
    expect(rec.error).toContain("fixture factory failed");
  });

  it("loads a package directory through its pi manifest", async () => {
    const rec = await recordExtension(join(fixtures, "pkg"));
    expect(rec).toMatchObject({ level: "supported", events: ["before_agent_start"] });
  });

  it("loads an extension that imports a runtime value from pi-coding-agent", async () => {
    const rec = await recordExtension(join(fixtures, "pi-runtime.js"));
    expect(rec).toMatchObject({ level: "supported", tools: ["fixture_runtime"] });
  });

  it("caches by mtime and size and records again after a change", async () => {
    const path = join(tmp, "changing.js");
    await cp(join(fixtures, "partial.js"), path);
    const first = await recordExtension(path);
    expect(await recordExtension(path)).toBe(first);
    await writeFile(path, "export default function (pi) { pi.on('context', () => undefined); }\n");
    await utimes(path, new Date(), new Date(Date.now() + 5000));
    const second = await recordExtension(path);
    expect(second).toEqual({ level: "supported", tools: [], events: ["context"], skipped: [] });
  });
});
