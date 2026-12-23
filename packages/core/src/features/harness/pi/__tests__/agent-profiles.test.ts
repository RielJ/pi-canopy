import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readAgentProfiles } from "../agent-profiles";

let agentDir: string;
beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pc-profiles-"));
});
afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

const write = (file: string, text: string) => {
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(join(agentDir, "agents", file), text);
};

it("reads the user's definitions, by name", async () => {
  write(
    "scout.md",
    "---\nname: scout\ndescription: Finds things\nmodel: sonnet\nthinking: low\nskills: tdd, unslop\n---\nYou scout.\n",
  );
  write("builder.md", "---\ndescription: Builds\ncolor: 3\n---\nYou build.\n");
  expect(await readAgentProfiles(agentDir)).toEqual([
    { name: "builder", description: "Builds", instructions: "You build.", skills: [] },
    {
      name: "scout",
      description: "Finds things",
      instructions: "You scout.",
      model: "sonnet",
      thinkingLevel: "low",
      skills: ["tdd", "unslop"],
    },
  ]);
});

it("reads a value with a colon in it, as the subagent extensions do", async () => {
  write("d.md", "---\nname: designer\ndescription: Use `a: b` here\nmodel: opus\n---\nDesign.\n");
  expect(await readAgentProfiles(agentDir)).toEqual([
    {
      name: "designer",
      description: "Use `a: b` here",
      instructions: "Design.",
      model: "opus",
      skills: [],
    },
  ]);
});

it("leaves out a file it cannot use and answers without a folder", async () => {
  expect(await readAgentProfiles(agentDir)).toEqual([]);
  write("empty.md", "---\nname: empty\n---\n");
  write("notes.txt", "not one");
  expect(await readAgentProfiles(agentDir)).toEqual([]);
});
