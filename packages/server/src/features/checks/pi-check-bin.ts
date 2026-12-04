import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export type PiCheckBinSource = "configured" | "environment" | "managed" | "legacy" | "path";

export type PiCheckBinResult =
  | {
      readonly kind: "found";
      readonly bin: string;
      readonly source: PiCheckBinSource;
      readonly missingConfigured?: string;
    }
  | { readonly kind: "disabled" }
  | { readonly kind: "missing"; readonly missingConfigured?: string };

type FindPiCheckBinOptions = {
  /** Explicit caller override. `null` disables discovery. */
  readonly configured?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly cwd?: string;
  readonly path?: string;
  readonly isExecutable?: (candidate: string) => boolean;
};

function executable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function expanded(candidate: string, home: string, cwd: string): string {
  if (candidate === "~") return home;
  if (candidate.startsWith("~/")) return join(home, candidate.slice(2));
  return isAbsolute(candidate) ? candidate : resolve(cwd, candidate);
}

function onPath(input: {
  readonly command: string;
  readonly path: string;
  readonly cwd: string;
  readonly isExecutable: (candidate: string) => boolean;
}): string | undefined {
  for (const segment of input.path.split(delimiter)) {
    const candidate = join(segment || input.cwd, input.command);
    if (input.isExecutable(candidate)) return candidate;
  }
  return undefined;
}

function resolveCandidate(input: {
  readonly candidate: string;
  readonly home: string;
  readonly cwd: string;
  readonly path: string;
  readonly isExecutable: (candidate: string) => boolean;
}): string | undefined {
  const candidate = input.candidate.trim();
  if (!candidate) return undefined;
  if (candidate.includes("/") || isAbsolute(candidate)) {
    const path = expanded(candidate, input.home, input.cwd);
    return input.isExecutable(path) ? path : undefined;
  }
  return onPath({
    command: candidate,
    path: input.path,
    cwd: input.cwd,
    isExecutable: input.isExecutable,
  });
}

/** Resolve the one shared pi-check executable without requiring PI_CHECK_BIN. */
export function findPiCheckBin(options: FindPiCheckBinOptions = {}): PiCheckBinResult {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const path = options.path ?? env.PATH ?? "";
  const isExecutable = options.isExecutable ?? executable;
  const configured = options.configured === undefined ? env.PI_CHECK_BIN : options.configured;

  if (configured?.trim().toLowerCase() === "off" || configured === null) {
    return { kind: "disabled" };
  }

  let missingConfigured: string | undefined;
  if (configured?.trim()) {
    const bin = resolveCandidate({
      candidate: configured,
      home,
      cwd,
      path,
      isExecutable,
    });
    if (bin) {
      return {
        kind: "found",
        bin,
        source: options.configured === undefined ? "environment" : "configured",
      };
    }
    missingConfigured = configured;
  }

  const managed = join(home, ".pi", "agent", "bin", "pi-check");
  if (isExecutable(managed)) {
    return { kind: "found", bin: managed, source: "managed", missingConfigured };
  }

  const legacy = join(home, ".local", "bin", "pi-check");
  if (isExecutable(legacy)) {
    return { kind: "found", bin: legacy, source: "legacy", missingConfigured };
  }

  const fromPath = onPath({ command: "pi-check", path, cwd, isExecutable });
  if (fromPath) {
    return { kind: "found", bin: fromPath, source: "path", missingConfigured };
  }

  return missingConfigured === undefined
    ? { kind: "missing" }
    : { kind: "missing", missingConfigured };
}
