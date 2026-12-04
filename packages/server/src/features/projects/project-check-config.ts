import { spawn } from "node:child_process";
import type {
  PiCheckProjectConfig,
  ProjectCheckConfigResponse,
} from "@pi-canopy/shared/api/endpoints";
import { PiCheckProjectConfigSchema } from "@pi-canopy/shared/api/endpoints";
import { z } from "zod";
import { findPiCheckBin } from "@/features/checks/pi-check-bin";

const PiCheckConfigOutputSchema = z.object({
  repo: PiCheckProjectConfigSchema,
  errors: z.array(z.string()),
});

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 1_000_000;

type CommandResult = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

function run(bin: string, args: readonly string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    const collect = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next) > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        return next.slice(0, MAX_OUTPUT_BYTES);
      }
      return next;
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = collect(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = collect(stderr, chunk);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export async function getProjectCheckConfig({
  repo,
  bin,
}: {
  repo: string;
  bin?: string | null;
}): Promise<ProjectCheckConfigResponse> {
  const detected = findPiCheckBin({ configured: bin });
  const executable = detected.kind === "found" ? detected.bin : undefined;
  if (executable === undefined) return { available: false, config: {}, errors: [] };
  try {
    const result = await run(executable, ["config", "get", "--repo", repo, "--json"]);
    const parsed = PiCheckConfigOutputSchema.parse(JSON.parse(result.stdout));
    return {
      available: true,
      config: parsed.repo,
      errors: parsed.errors,
    };
  } catch (error: unknown) {
    return {
      available: false,
      config: {},
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export async function putProjectCheckConfig({
  repo,
  config,
  bin,
}: {
  repo: string;
  config: PiCheckProjectConfig;
  bin?: string | null;
}): Promise<ProjectCheckConfigResponse> {
  const detected = findPiCheckBin({ configured: bin });
  const executable = detected.kind === "found" ? detected.bin : undefined;
  if (executable === undefined) throw new Error("pi-check is not available");
  const result = await run(executable, [
    "config",
    "set",
    "--repo",
    repo,
    "--values",
    JSON.stringify(config),
  ]);
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `pi-check exited ${result.code ?? "without a status"}`);
  }
  return getProjectCheckConfig({ repo, bin: executable });
}
