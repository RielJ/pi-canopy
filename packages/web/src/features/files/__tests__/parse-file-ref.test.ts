import { describe, expect, it } from "vitest";
import { clampLineRange, parseFileRef } from "../parse-file-ref";

describe("parseFileRef", () => {
  it.each([
    // From the reference reply and tool row.
    ["crates/ship/std/01-core.sexp", "crates/ship/std/01-core.sexp"],
    ["maps/02-words.sexp", "maps/02-words.sexp"],
    ["http/22-pages-and-routes.rejected.sexp", "http/22-pages-and-routes.rejected.sexp"],
    ["tasks/questions/6df2-maps-and-sets.md", "tasks/questions/6df2-maps-and-sets.md"],
    ["packages/server/src/features/auth/auth.ts", "packages/server/src/features/auth/auth.ts"],
    ["auth.ts", "auth.ts"],
    ["README.md", "README.md"],
    ["package.json", "package.json"],
    ["./src/main.tsx", "./src/main.tsx"],
    ["/repo/src/main.tsx", "/repo/src/main.tsx"],
    ["packages/web/.oxlintrc.json", "packages/web/.oxlintrc.json"],
    ["node_modules/@types/node/index.d.ts", "node_modules/@types/node/index.d.ts"],
  ])("reads %s as a path", (text, path) => {
    expect(parseFileRef(text)).toEqual({ path });
  });

  it.each([
    ["src/auth.ts:12", "src/auth.ts", 12, 12],
    ["src/auth.ts:12-20", "src/auth.ts", 12, 20],
    ["src/auth.ts#L12", "src/auth.ts", 12, 12],
    ["src/auth.ts#L12-L20", "src/auth.ts", 12, 20],
    ["src/auth.ts#L12-20", "src/auth.ts", 12, 20],
    ["src/auth.ts:12:5", "src/auth.ts", 12, 12],
    ["auth.ts:7", "auth.ts", 7, 7],
  ])("reads the lines in %s", (text, path, start, end) => {
    expect(parseFileRef(text)).toEqual({ path, lines: { start, end } });
  });

  it("trims surrounding whitespace", () => {
    expect(parseFileRef("  maps/02-words.sexp ")).toEqual({ path: "maps/02-words.sexp" });
  });

  it.each([
    "Meta.MapPart",
    "Meta.Term.place",
    "Std.Map",
    "canopy.session",
    "canopy.web",
    "syntax::map_and_set_literals_render_with_percent_braces_and_round_trip",
    "https://example.com/docs/index.html",
    "file:///repo/src/auth.ts",
    "1.2.3",
    "v1.2",
    "e.g.",
    "a/b",
    "src/features/",
    "src//auth.ts",
    "from_sorted_trusted",
    '"map" 1',
    "git log --oneline -3",
    "src/**/*.ts",
    "src/{a,b}.ts",
    "Display",
    "",
    "auth.ts:0",
    "auth.ts:20-12",
    "auth.ts:",
    "~/notes.md",
    "$HOME/notes.md",
  ])("does not read %j as a path", (text) => {
    expect(parseFileRef(text)).toBeNull();
  });
});

describe("clampLineRange", () => {
  it.each([
    [{ start: 12, end: 20 }, 19, { start: 12, end: 19 }],
    [{ start: 2, end: 3 }, 5, { start: 2, end: 3 }],
    [{ start: 19, end: 19 }, 19, { start: 19, end: 19 }],
    [{ start: 5, end: 40 }, 5, { start: 5, end: 5 }],
  ])("clamps %o to a %i-line file", (lines, lineCount, clamped) => {
    expect(clampLineRange(lines, lineCount)).toEqual(clamped);
  });

  it("drops a range that starts past the end of the file", () => {
    expect(clampLineRange({ start: 20, end: 25 }, 19)).toBeUndefined();
    expect(clampLineRange({ start: 1, end: 1 }, 0)).toBeUndefined();
  });

  it("keeps no range as no range", () => {
    expect(clampLineRange(undefined, 19)).toBeUndefined();
  });
});
