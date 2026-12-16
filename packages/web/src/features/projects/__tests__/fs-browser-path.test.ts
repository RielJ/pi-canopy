import type { FsEntry } from "@pi-canopy/shared/contract/projects/project";
import { describe, expect, it } from "vitest";
import { filterEntries, pathStatus, suggestionSource, trimSlash } from "../fs-browser-path";

const ROOTS = ["/Users/dev"];
const entry = (path: string, isGit = false): FsEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  isGit,
});

describe("suggestionSource", () => {
  it("lists the roots before anything absolute is typed", () => {
    expect(suggestionSource("", ROOTS)).toEqual({ kind: "roots", filter: "" });
    expect(suggestionSource("~/code", ROOTS)).toEqual({ kind: "roots", filter: "~/code" });
  });

  it("lists the typed folder when the path ends in a slash", () => {
    expect(suggestionSource("/Users/dev/code/", ROOTS)).toEqual({
      kind: "dir",
      dir: "/Users/dev/code",
      prefix: "",
    });
  });

  it("lists the parent filtered by the last name otherwise", () => {
    expect(suggestionSource("/Users/dev/code/bl", ROOTS)).toEqual({
      kind: "dir",
      dir: "/Users/dev/code",
      prefix: "bl",
    });
  });

  it("never lists a folder above the roots", () => {
    expect(suggestionSource("/Users/de", ROOTS)).toEqual({ kind: "roots", filter: "/Users/de" });
    expect(suggestionSource("/Users/devops/x", ROOTS)).toEqual({
      kind: "roots",
      filter: "/Users/devops/x",
    });
  });
});

describe("filterEntries", () => {
  const entries = [entry("/a/Blog", true), entry("/a/notes")];
  it("matches names by prefix, ignoring case", () => {
    expect(filterEntries(entries, { kind: "dir", dir: "/a", prefix: "bl" })).toEqual([entries[0]]);
  });
  it("matches roots by path prefix", () => {
    expect(filterEntries(entries, { kind: "roots", filter: "/a/n" })).toEqual([entries[1]]);
  });
});

describe("pathStatus", () => {
  const siblings = [entry("/a/repo", true), entry("/a/plain"), entry("/a/empty")];
  const base = { siblings, siblingsFailed: false, children: undefined };
  it("names a repo, a missing folder and nothing typed", () => {
    expect(pathStatus({ ...base, path: "/a/repo" })).toBe("git");
    expect(pathStatus({ ...base, path: "/a/new" })).toBe("missing");
    expect(pathStatus({ ...base, path: null })).toBe("none");
  });
  it("needs the children to tell an empty folder from a plain one", () => {
    expect(pathStatus({ ...base, path: "/a/plain" })).toBe("loading");
    expect(pathStatus({ ...base, path: "/a/plain", children: [entry("/a/plain/x")] })).toBe(
      "folder",
    );
    expect(pathStatus({ ...base, path: "/a/empty", children: [] })).toBe("empty");
  });
  it("lets the server decide when the parent can't be listed", () => {
    expect(pathStatus({ ...base, path: "/a/x", siblingsFailed: true })).toBe("unknown");
  });
});

describe("trimSlash", () => {
  it("drops trailing slashes but keeps the root", () => {
    expect(trimSlash("/a/b//")).toBe("/a/b");
    expect(trimSlash("/")).toBe("/");
  });
});
