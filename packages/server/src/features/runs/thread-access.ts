import type { ThreadAccess } from "@pi-canopy/shared/tree-metrics/thread-stats";
import type { ConfiguredCommand } from "./tools/argv-policy";

/**
 * The side panel's view of a read-only Discuss node's `run` allowlist. A repo script runs under
 * several argvs (`pnpm test`, `pnpm run test`), so each name shows once, with its first argv.
 * Saved commands with an empty argv are dropped: they can never match a call.
 */
export function allowlistAccess({
  repo,
  saved,
}: {
  repo: readonly ConfiguredCommand[];
  saved: readonly (readonly string[])[];
}): Extract<ThreadAccess, { kind: "allowlist" }> {
  const byName = new Map<string, ConfiguredCommand>();
  for (const command of repo) {
    if (!byName.has(command.name)) byName.set(command.name, command);
  }
  return {
    kind: "allowlist",
    repo: [...byName.values()].map(({ name, argv, extraArgs }) => ({
      name,
      argv: [...argv],
      extraArgs,
    })),
    saved: saved.flatMap((argv) => {
      const [program, ...rest] = argv;
      return program === undefined ? [] : [[program, ...rest]];
    }),
  };
}
