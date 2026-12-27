import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { takeTurns } from "../clashing-commands";

let dir: string;
let piCheck: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-turns-"));
  piCheck = join(dir, "pi-check");
  // Stands in for the CLI: `resolve` knows one clashing program, `run` runs what follows `--`.
  writeFileSync(
    piCheck,
    `#!/bin/bash
if [ "$1" = resolve ]; then
  case "$*" in *agent-browser*) kind=conflict;; *broken*) exit 1;; *) kind=safe;; esac
  echo "{\\"classification\\":{\\"kind\\":\\"$kind\\"}}"; exit
fi
echo "$*" | head -1 > "${dir}/run"
while [ "$1" != -- ]; do shift; done; shift; exec "$@"
`,
  );
  chmodSync(piCheck, 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const turns = (command: string, timeout?: number) =>
  takeTurns({ command, timeout }, { piCheck, cwd: dir, sessionKey: "node-1" });

it("runs a clashing command through pi-check, unchanged, with time to wait", async () => {
  const command = `agent-browser() { echo "it's $1"; }\nagent-browser "a  b" | tr a-z A-Z; exit 3`;
  const call = await turns(command, 60);
  expect(call?.timeout).toBe(960);
  let result: unknown;
  try {
    execFileSync("bash", ["-c", call?.command ?? ""], { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    result = error;
  }
  expect(result).toMatchObject({ status: 3, stdout: "IT'S A  B\n" });
  expect(execFileSync("cat", [join(dir, "run")], { encoding: "utf8" })).toContain(
    "--timeout 60 --force",
  );
});

it("leaves every other command alone", async () => {
  expect(await turns("bun test")).toBeUndefined();
  expect(await turns("broken")).toBeUndefined();
  expect(await turns("PI_CHECK=off agent-browser open x")).toBeUndefined();
  rmSync(piCheck);
  expect(await turns("agent-browser open x")).toBeUndefined();
});
