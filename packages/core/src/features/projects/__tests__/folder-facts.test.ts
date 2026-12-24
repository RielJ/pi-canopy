import { expect, it } from "vitest";
import { parseStatus, remoteLabel } from "../folder-facts";

it.each([
  ["https://github.com/me/app.git\n", "github.com/me/app"],
  ["https://me:token@github.com/me/app", "github.com/me/app"],
  ["git@github.com:me/app.git", "github.com/me/app"],
  ["ssh://git@host.dev:2222/me/app.git", "host.dev:2222/me/app"],
  ["/srv/git/app.git", "/srv/git/app"],
])("shows the remote %j as %s", (address, label) => {
  expect(remoteLabel(address)).toBe(label);
});

it("reads the branch, what is not pushed or pulled, and every changed file", () => {
  const text = [
    "# branch.oid 1234",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    "1 .M N... 100644 100644 100644 a a README.md",
    "2 R. N... 100644 100644 100644 a a R100 new.ts\told.ts",
    "? notes.txt",
    "",
  ].join("\n");
  expect(parseStatus(text)).toEqual({ branch: "main", ahead: 2, behind: 1, uncommitted: 3 });
  expect(parseStatus("# branch.oid 1\n# branch.head (detached)\n")).toEqual({
    branch: null,
    ahead: null,
    behind: null,
    uncommitted: 0,
  });
});
