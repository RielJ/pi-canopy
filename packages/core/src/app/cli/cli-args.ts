/**
 * The server entry's command line (spec §8), parsed with `node:util` `parseArgs`. No arguments
 * starts the server; `pair`, `pin` and `sessions revoke --all` run once against the data dir and
 * exit.
 */
import { parseArgs } from "node:util";

export type CliCommand =
  | { readonly kind: "serve" }
  | { readonly kind: "pair" }
  | { readonly kind: "set-pin" }
  | { readonly kind: "remove-pin" }
  | { readonly kind: "revoke-all-sessions" }
  | { readonly kind: "help" }
  /** Bad arguments: print `message` and {@link USAGE} on stderr, exit {@link EXIT_USAGE}. */
  | { readonly kind: "usage-error"; readonly message: string };

/** Exit code for bad arguments (the shell convention for misuse). */
export const EXIT_USAGE = 2;

export const USAGE = `Usage: bun canopy [command]

Commands:
  (none)                   Start the server.
  pair                     Print a single-use pair link and its QR code, then exit.
  pin                      Set the PIN that signs in browsers on this machine, then exit.
  pin off                  Remove the PIN, then exit.
  sessions revoke --all    Sign out every paired device, then exit.

Options:
  -h, --help               Show this help.
`;

function usageError(message: string): CliCommand {
  return { kind: "usage-error", message };
}

/** The command `argv` (the arguments after the script path) asks for. Never throws. */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        all: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help === true) return { kind: "help" };
  const all = values.all === true;
  const [command, sub, ...rest] = positionals;

  switch (command) {
    case undefined:
      return all ? usageError("--all needs a command: sessions revoke --all") : { kind: "serve" };
    case "pair":
      if (positionals.length > 1) return usageError(`pair takes no arguments`);
      return all ? usageError("pair takes no --all") : { kind: "pair" };
    case "pin":
      if (all) return usageError("pin takes no --all");
      if (sub === undefined) return { kind: "set-pin" };
      // Never echo what was typed: it may be the PIN itself.
      return sub === "off" && rest.length === 0
        ? { kind: "remove-pin" }
        : usageError("pin takes no arguments but off: it asks for the PIN");
    case "sessions":
      if (sub !== "revoke" || rest.length > 0) {
        return usageError(
          sub === undefined
            ? "sessions needs a subcommand"
            : `unknown sessions command: ${positionals.slice(1).join(" ")}`,
        );
      }
      // Revoking one session by id is the web settings' job; the CLI only signs out everything.
      return all
        ? { kind: "revoke-all-sessions" }
        : usageError("sessions revoke needs --all (it signs out every device)");
    default:
      return usageError(`unknown command: ${command}`);
  }
}
