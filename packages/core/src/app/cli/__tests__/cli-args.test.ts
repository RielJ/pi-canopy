import { describe, expect, it } from "vitest";
import { serverPathsFor } from "@/app/config";
import { type OneShotCommand, runCliCommand } from "../cli";
import { EXIT_USAGE, parseCliArgs, USAGE } from "../cli-args";

describe("parseCliArgs", () => {
  it("starts the server with no arguments", () => {
    expect(parseCliArgs([])).toEqual({ kind: "serve" });
  });

  it("parses pair", () => {
    expect(parseCliArgs(["pair"])).toEqual({ kind: "pair" });
  });

  it("parses pin and pin off, and never repeats a PIN typed as an argument", () => {
    expect(parseCliArgs(["pin"])).toEqual({ kind: "set-pin" });
    expect(parseCliArgs(["pin", "off"])).toEqual({ kind: "remove-pin" });
    const refused = parseCliArgs(["pin", "246810"]);
    expect(refused.kind).toBe("usage-error");
    expect(JSON.stringify(refused)).not.toContain("246810");
  });

  it("parses sessions revoke --all, with the flag anywhere", () => {
    expect(parseCliArgs(["sessions", "revoke", "--all"])).toEqual({ kind: "revoke-all-sessions" });
    expect(parseCliArgs(["--all", "sessions", "revoke"])).toEqual({ kind: "revoke-all-sessions" });
  });

  it("parses --help and -h", () => {
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["pair", "-h"])).toEqual({ kind: "help" });
  });

  it.each([
    [["sessions", "revoke"], "sessions revoke needs --all"],
    [["sessions"], "sessions needs a subcommand"],
    [["sessions", "list"], "unknown sessions command: list"],
    [["sessions", "revoke", "abc", "--all"], "unknown sessions command: revoke abc"],
    [["bogus"], "unknown command: bogus"],
    [["pair", "extra"], "pair takes no arguments"],
    [["pair", "--all"], "pair takes no --all"],
    [["--all"], "--all needs a command"],
    [["--nope"], "Unknown option '--nope'"],
    [["sessions", "revoke", "--all=yes"], "--all"],
  ])("refuses %j", (argv, message) => {
    expect(parseCliArgs(argv)).toEqual({
      kind: "usage-error",
      message: expect.stringContaining(message),
    });
  });
});

/** What `main.ts` hands to {@link runCliCommand}: anything but `serve`. */
function oneShot(argv: readonly string[]): OneShotCommand {
  const command = parseCliArgs(argv);
  if (command.kind === "serve") throw new Error(`${argv.join(" ")} starts the server`);
  return command;
}

/** Collects what a command writes. */
function sink() {
  const chunks: string[] = [];
  return { text: () => chunks.join(""), write: (chunk: string) => chunks.push(chunk) };
}

describe("USAGE", () => {
  it("names `bun canopy`, not pnpm", () => {
    expect(USAGE).toContain("Usage: bun canopy");
    expect(USAGE).not.toContain("pnpm");
  });
});

describe("runCliCommand exit codes", () => {
  // Neither command touches the disk, so these paths are never created.
  const paths = serverPathsFor({ dataDir: "/nonexistent/data", configDir: "/nonexistent/config" });

  it("writes usage to stderr and exits 2 on a usage error", async () => {
    const out = sink();
    const err = sink();
    const code = await runCliCommand({
      command: oneShot(["sessions", "revoke"]),
      paths,
      io: { out, err },
    });
    expect(code).toBe(EXIT_USAGE);
    expect(out.text()).toBe("");
    expect(err.text()).toBe(`sessions revoke needs --all (it signs out every device)\n\n${USAGE}`);
  });

  it("writes an unknown command's usage to stderr and exits 2", async () => {
    const out = sink();
    const err = sink();
    const code = await runCliCommand({ command: oneShot(["bogus"]), paths, io: { out, err } });
    expect(code).toBe(2);
    expect(out.text()).toBe("");
    expect(err.text()).toContain("unknown command: bogus");
    expect(err.text()).toContain(USAGE);
  });

  it("writes help to stdout and exits 0", async () => {
    const out = sink();
    const err = sink();
    const code = await runCliCommand({ command: { kind: "help" }, paths, io: { out, err } });
    expect(code).toBe(0);
    expect(out.text()).toBe(USAGE);
    expect(err.text()).toBe("");
  });
});
