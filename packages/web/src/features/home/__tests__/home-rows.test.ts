import { sampleData } from "@/mocks/fixtures";
import { MOCK_PROJECTS } from "@/mocks/projects-mock";
import { chatRowOf } from "@/mocks/thread-fixtures";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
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

  it("keeps the projects in view when many sessions wait, and finds the rest by title", () => {
    const [thread] = sampleData(0).threads.map(chatRowOf);
    if (thread === undefined) throw new Error("sampleData has no threads");
    const withThread = projects.map((item, index) =>
      index === 0 ? { ...item, threads: [thread] } : item,
    );
    const next = [1, 2, 3, 4, 5].map((at): NextRow => ({
      group: "needs-you",
      threadId: `t${at}`,
      rootId: thread.rootId,
      shortId: `t${at}`,
      title: `Session ${at}`,
      meta: "",
      lastActivityAt: at,
    }));
    const sections = (text: string) =>
      homeSections({ text, projects: withThread, next, folders: [] });
    const [turn, recent] = sections("");
    expect(turn?.label).toBe("Your turn: 3 newest of 5");
    expect(turn?.rows.map((row) => row.key)).toEqual(
      ["t5", "t4", "t3"].map((id) => `waiting:needs-you:${id}`),
    );
    expect(recent?.label).toBe("Recent");
    expect(sections("Session 1").flatMap(({ rows }) => rows.map((row) => row.key))).toContain(
      "waiting:needs-you:t1",
    );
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
