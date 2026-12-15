/**
 * How the server starts a host process. Lives with the contract so the server never hard-codes
 * paths into this package. Relative imports only: the server imports this file as source.
 */
import { fileURLToPath } from "node:url";
import type { HostClass } from "./messages";

export interface HostLaunch {
  command: string;
  args: string[];
  /** Merge over the server's env. The host strips what it must not inherit (`host-env.ts`). */
  env: Record<string, string>;
}

/**
 * `release`: a release folder (the server's snapshot under `<dataDir>/pi-runtime/`), `"bundled"`
 * for the SDK this package ships, or omitted to let the host resolve the user's release itself.
 */
export function hostLaunch(options: {
  hostId: string;
  hostClass: HostClass;
  dataDir: string;
  release?: string;
}): HostLaunch {
  const main = fileURLToPath(new URL("../../app/main.ts", import.meta.url));
  return {
    command: process.execPath,
    args: [
      "--import",
      import.meta.resolve("tsx"),
      main,
      "--id",
      options.hostId,
      "--class",
      options.hostClass,
      "--data-dir",
      options.dataDir,
      ...(options.release ? ["--release", options.release] : []),
    ],
    // tsx resolves the host's `@/` paths from this tsconfig, not from the cwd's.
    env: { TSX_TSCONFIG_PATH: fileURLToPath(new URL("../../../tsconfig.json", import.meta.url)) },
  };
}
