import { describe, expect, it } from "vitest";
import { ownerNoticeText, resolverText, routeConflict } from "./merge-conflict-route";

const owners = [
  { ownerId: "area", path: "src" },
  { ownerId: "c", path: "src/c" },
  { ownerId: "s", path: "src/s" },
  { ownerId: "s", path: "docs/s.md" },
];

describe("routeConflict", () => {
  it("stays with you when no node owns a conflicted file", () => {
    expect(routeConflict(["README.md"], owners)).toEqual({ kind: "user", files: ["README.md"] });
    expect(routeConflict(["src/c/x.ts"], [])).toEqual({ kind: "user", files: ["src/c/x.ts"] });
  });

  it("gives each file to its most specific owner", () => {
    const route = routeConflict(["src/c/x.ts", "src/other.ts"], owners);
    expect(route).toMatchObject({ kind: "node" });
    if (route.kind !== "node") return;
    expect([...route.owners]).toEqual([
      ["c", ["src/c/x.ts"]],
      ["area", ["src/other.ts"]],
    ]);
  });

  it("picks the owner of the most files to resolve, and lists unowned files", () => {
    const route = routeConflict(["src/c/x.ts", "src/s/a.ts", "docs/s.md", "README.md"], owners);
    expect(route).toEqual({
      kind: "node",
      resolver: "s",
      owners: new Map([
        ["c", ["src/c/x.ts"]],
        ["s", ["src/s/a.ts", "docs/s.md"]],
      ]),
      unowned: ["README.md"],
    });
  });

  it("breaks a tie with the owner of the first file", () => {
    const route = routeConflict(["src/s/a.ts", "src/c/x.ts"], owners);
    expect(route).toMatchObject({ kind: "node", resolver: "s" });
  });
});

describe("resolver and owner texts", () => {
  it("tells the resolver to merge base and names every file's owner", () => {
    const route = routeConflict(["src/c/x.ts", "src/s/a.ts", "docs/s.md", "README.md"], owners);
    if (route.kind !== "node") throw new Error("expected a node route");
    const text = resolverText({ baseBranch: "main", route, name: (id) => `"${id}"` });
    expect(text).toContain("run `git merge main`");
    expect(text).toContain('- src/c/x.ts (owned by "c")');
    expect(text).toContain("- src/s/a.ts (yours)");
    expect(text).toContain("- README.md (no owner)");
    expect(text).toContain("call `finish`");
  });

  it("tells another owner who resolves its files", () => {
    expect(ownerNoticeText({ baseBranch: "main", files: ["src/c/x.ts"], resolver: '"s"' })).toBe(
      'Merging the tree into main conflicts in src/c/x.ts, which you own. "s" merges main and ' +
        "resolves it, keeping your intent.",
    );
  });
});
