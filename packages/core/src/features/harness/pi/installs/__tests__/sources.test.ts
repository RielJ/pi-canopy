import { describe, expect, it } from "vitest";
import { InstallError } from "../installer";
import { parseInstallSource } from "../sources";

describe("parseInstallSource (FR-7)", () => {
  it.each([
    ["owner/repo", { kind: "github", owner: "owner", repo: "repo" }],
    [
      "  vercel-labs/agent-skills  ",
      { kind: "github", owner: "vercel-labs", repo: "agent-skills" },
    ],
    ["owner/repo/my-skill", { kind: "github", owner: "owner", repo: "repo", skill: "my-skill" }],
    ["https://github.com/owner/repo", { kind: "github", owner: "owner", repo: "repo" }],
    ["https://github.com/owner/repo.git", { kind: "github", owner: "owner", repo: "repo" }],
    ["https://github.com/owner/repo/", { kind: "github", owner: "owner", repo: "repo" }],
    [
      "https://github.com/owner/repo/tree/main",
      { kind: "github", owner: "owner", repo: "repo", ref: "main" },
    ],
    [
      "https://github.com/owner/repo/tree/v1.2/skills/foo",
      { kind: "github", owner: "owner", repo: "repo", ref: "v1.2", subpath: "skills/foo" },
    ],
    ["npm:pi-foo", { kind: "npm", name: "pi-foo" }],
    ["npm:pi-foo@1.2.3", { kind: "npm", name: "pi-foo", version: "1.2.3" }],
    ["npm:@scope/pi-foo", { kind: "npm", name: "@scope/pi-foo" }],
    ["npm:@scope/pi-foo@^2", { kind: "npm", name: "@scope/pi-foo", version: "^2" }],
  ])("parses %s", (raw, expected) => {
    expect(parseInstallSource(raw)).toEqual(expected);
  });

  it.each([
    "",
    "owner",
    "owner/repo/skill/extra",
    "../repo",
    "owner/..",
    "owner/repo/..",
    "-owner/repo",
    "http://github.com/owner/repo",
    "https://gitlab.com/owner/repo",
    "https://github.com/owner",
    "https://github.com/owner/repo/blob/main/x",
    "https://github.com/owner/repo/tree/main/../../etc",
    "https://github.com/owner/repo/tree/..",
    "https://github.com/owner/repo/tree/main/%2e%2e",
    "https://github.com/owner/repo?x=1",
    "https://user@github.com/owner/repo",
    "npm:",
    "npm:Pi-Foo",
    "npm:pi-foo@",
    "npm:pi foo",
    "file:///tmp/repo",
    "/tmp/repo",
    "git@github.com:owner/repo.git",
  ])("refuses %j with bad_request naming the accepted forms", (raw) => {
    let thrown: unknown;
    try {
      parseInstallSource(raw);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(InstallError);
    expect(thrown).toMatchObject({ code: "bad_request" });
    expect(String((thrown as Error).message)).toContain("owner/repo");
  });
});
