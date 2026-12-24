import { MOCK_PROJECTS } from "@/mocks/projects-mock";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import { describe, expect, it } from "vitest";
import { homeSections, shortPath } from "../home-rows";

const projects = MOCK_PROJECTS.map((project) => ({ project, threads: [], shells: [] }));
const folder = (path: string): FsEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  isGit: true,
});

const listed = (text: string, folders: readonly FsEntry[] = []) =>
  homeSections({ text, projects, next: [], folders }).map(({ label, rows }) => [
    label,
    ...rows.map((row) => row.key),
  ]);

describe("homeSections", () => {
  it("lists every project when nothing is typed", () => {
    expect(listed(" ")).toEqual([["Recent", "project:p-canopy", "project:p-ship"]]);
  });

  it("leaves a folder out when it is already a project", () => {
    const folders = [folder("/Users/dev/code/shop"), folder("/Users/dev/code/shoes")];
    expect(listed("sho", folders)).toEqual([
      ["Projects", "project:p-ship"],
      ["Folders", "folder:/Users/dev/code/shoes"],
    ]);
  });
});

describe("shortPath", () => {
  it("shortens only the home folder itself", () => {
    expect(shortPath("/Users/dev/code", "/Users/dev")).toBe("~/code");
    expect(shortPath("/Users/dev", "/Users/dev")).toBe("~");
    expect(shortPath("/Users/developer/code", "/Users/dev")).toBe("/Users/developer/code");
  });
});
