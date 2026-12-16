import { describe, expect, it } from "vitest";
import { pastedSource } from "../install-source";

describe("pastedSource (FR-7)", () => {
  it.each([
    "acme/agent-skills",
    "acme/agent-skills/release-notes",
    "https://github.com/acme/agent-skills",
    "https://github.com/acme/agent-skills/tree/main/skills/release-notes",
    "npm:pi-hello",
    "npm:@acme/pi-tools@1.2.3",
  ])("accepts %s", (source) => {
    expect(pastedSource(`  ${source} `)).toBe(source);
  });

  it.each([
    "react",
    "react hooks",
    "a/b/c/d",
    "http://github.com/a/b",
    "npm:",
    "git@github.com:a/b",
  ])("treats %s as a search", (text) => {
    expect(pastedSource(text)).toBeNull();
  });
});
