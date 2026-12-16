import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "../utils";

/** The app's own font-size tokens (`--text-<name>:` under `@theme`), read from the stylesheet. */
const SIZE_TOKENS = [
  ...readFileSync(join(import.meta.dirname, "../../app/index.css"), "utf8").matchAll(
    /--text-(?<name>[a-z0-9]+):/g,
  ),
].flatMap(({ groups }) => (groups?.name === undefined ? [] : [groups.name]));

describe("cn", () => {
  it("finds the app's size tokens", () => {
    expect(SIZE_TOKENS).toEqual(expect.arrayContaining(["small", "micro"]));
  });

  // An unregistered `text-<name>` merges as a colour, so a later colour class silently drops it.
  it.each(SIZE_TOKENS)("treats text-%s as a font size, not a colour", (name) => {
    expect(cn(`text-${name}`, "text-foreground")).toBe(`text-${name} text-foreground`);
    expect(cn("text-sm", `text-${name}`)).toBe(`text-${name}`);
  });
});
