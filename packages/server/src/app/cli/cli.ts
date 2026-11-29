/**
 * The one-shot commands of the server entry (spec §8): `pair` and `sessions revoke --all`.
 *
 * Each opens `<dataDir>/auth.sqlite` and the auth secret itself, with the config loader the server
 * uses, and never calls a running server. It does not take the data-dir lock: a running server
 * holds it, and these commands must work with the server up or down. `auth.sqlite` is in WAL mode
 * with a busy timeout (`openAuth`), so the two processes share it without SQLITE_BUSY.
 */
import { type Logger, pino } from "pino";
import { type OpenedAuth, openAuth } from "@/features/auth/create-auth";
import { revokeAllOwnerSessions } from "@/features/auth/owner";
import {
  mintPairLink,
  renderPairLinkForTerminal,
  type TerminalOut,
} from "@/features/auth/pair-link/pair-link";
import { loadOrCreateAuthSecret } from "@/features/auth/secret";
import { appOrigin, ensureServerDirs, loadNetworkConfig, type ServerPaths } from "@/app/config";
import { type CliCommand, EXIT_USAGE, USAGE } from "./cli-args";

/** The commands {@link runCliCommand} runs; `serve` is `runServer`'s. */
export type OneShotCommand = Exclude<CliCommand, { kind: "serve" }>;

type CliIo = {
  /** Where results go: the pair link, the revoke count, help. */
  readonly out: TerminalOut;
  /** Where usage errors and failures go. */
  readonly err: { write(chunk: string): unknown };
};

/**
 * Run one command and return its exit code: 0 on success, {@link EXIT_USAGE} for bad arguments,
 * 1 when the command failed (bad config, unreadable secret, database error).
 */
export async function runCliCommand({
  command,
  paths,
  env = process.env,
  io,
  log = pino({ name: "pi-canopy-cli", level: "warn" }, pino.destination(2)),
}: {
  command: OneShotCommand;
  paths: ServerPaths;
  env?: NodeJS.ProcessEnv;
  io: CliIo;
  /** better-auth's warnings. Default: pino on stderr at `warn`. */
  log?: Logger;
}): Promise<number> {
  switch (command.kind) {
    case "help":
      io.out.write(USAGE);
      return 0;
    case "usage-error":
      io.err.write(`${command.message}\n\n${USAGE}`);
      return EXIT_USAGE;
    case "pair":
      return withAuth({ paths, env, io, log }, async ({ opened, origin }) => {
        const link = await mintPairLink({ opened, origin });
        // A pipe gets the bare URL (for scripts and the clipboard); a terminal also gets the QR code.
        io.out.write(
          io.out.isTTY === true ? await renderPairLinkForTerminal(link) : `${link.url}\n`,
        );
      });
    case "revoke-all-sessions":
      return withAuth({ paths, env, io, log }, async ({ opened }) => {
        const count = await revokeAllOwnerSessions(opened.auth);
        io.out.write(
          `Revoked ${count} device ${count === 1 ? "session" : "sessions"}. Every device must pair again.\n`,
        );
      });
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}

/** Open auth the way `createServer` does, run `body`, close it. A thrown error is exit 1. */
async function withAuth(
  { paths, env, io, log }: { paths: ServerPaths; env: NodeJS.ProcessEnv; io: CliIo; log: Logger },
  body: (input: { opened: OpenedAuth; origin: string }) => Promise<void>,
): Promise<number> {
  let opened: OpenedAuth | undefined;
  try {
    await ensureServerDirs(paths);
    const network = await loadNetworkConfig({ paths, env });
    const origin = appOrigin({ network });
    const secret = await loadOrCreateAuthSecret({ path: paths.authSecret });
    opened = await openAuth({
      path: paths.authDb,
      secret,
      baseURL: origin,
      trustedOrigins: network.trustedOrigins,
      log: log.child({ feature: "auth" }),
    });
    await body({ opened, origin });
    return 0;
  } catch (error) {
    io.err.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    opened?.close();
  }
}
