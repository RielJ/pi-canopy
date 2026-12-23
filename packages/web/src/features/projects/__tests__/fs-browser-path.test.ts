import type { FsEntry } from "@pi-canopy/shared/projects/project";
import { describe, expect, it } from "vitest";
import {
  filterEntries,
  folderAbove,
  pathStatus,
  suggestionSource,
  trimSlash,
} from "../fs-browser-path";

const ROOTS = ["/Users/dev"];
const entry = (path: string, isGit = false): FsEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  isGit,
});

describe("suggestionSource", () => {
  it("lists the roots before anything is typed, and searches for a name", () => {
    expect(suggestionSource("", ROOTS)).toEqual({ kind: "roots", filter: "" });
    expect(suggestionSource("~/", ROOTS)).toEqual({ kind: "roots", filter: "" });
    expect(suggestionSource("ca", ROOTS)).toEqual({ kind: "search", text: "ca" });
    expect(suggestionSource("~/code", ROOTS)).toEqual({ kind: "search", text: "code" });
  });

  it("lists the typed folder when the path ends in a slash", () => {
    expect(suggestionSource("/Users/dev/code/", ROOTS)).toEqual({
      kind: "dir",
      dir: "/Users/dev/code",
      name: "",
    });
  });

  it("lists the parent filtered by the last name otherwise", () => {
    expect(suggestionSource("/Users/dev/code/bl", ROOTS)).toEqual({
      kind: "dir",
      dir: "/Users/dev/code",
      name: "bl",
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
  it("matches names fuzzily, ignoring case", () => {
    for (const name of ["bl", "log", "bg"]) {
      expect(filterEntries(entries, { kind: "dir", dir: "/a", name })).toEqual([entries[0]]);
    }
  });
  it("matches roots by path prefix", () => {
    expect(filterEntries(entries, { kind: "roots", filter: "/a/n" })).toEqual([entries[1]]);
  });
});

describe("folderAbove", () => {
  it("names the folders between the root and the match", () => {
    expect(folderAbove("/Users/dev/code/clients/acme", ROOTS)).toBe("code/clients");
    expect(folderAbove("/Users/dev/code", ROOTS)).toBe("");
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
