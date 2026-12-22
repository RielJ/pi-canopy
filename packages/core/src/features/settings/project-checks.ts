/** A project's check rules, read and written by the `pi-check` binary in the repo's own config. */
import { execFile } from "node:child_process";
import {
  type ProjectChecksView,
  ProjectChecksViewSchema,
} from "@pi-canopy/shared/settings/project-settings";
import type { ProjectChecksResponse } from "@pi-canopy/shared/settings/settings-routes";
import { z } from "zod";

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 1_000_000;

const ConfigOutputSchema = z.object({
  repo: ProjectChecksViewSchema,
  errors: z.array(z.string()),
});

type Finished = { readonly failed: boolean; readonly stdout: string; readonly stderr: string };

/** Rejects when the binary did not run to its end; an exit code other than 0 is `failed`. */
function run(bin: string, args: readonly string[]): Promise<Finished> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, killSignal: "SIGKILL" },
      (error, stdout, stderr) => {
        if (error === null) resolve({ failed: false, stdout, stderr });
        else if (error.killed === true) reject(new Error("pi-check took too long"));
        else if (typeof error.code === "number") resolve({ failed: true, stdout, stderr });
        else reject(error);
      },
    );
  });
}

/** `available: false` when pi-check is missing or its answer cannot be read. */
export async function readProjectChecks({
  bin,
  repo,
}: {
  bin: string | undefined;
  repo: string;
}): Promise<ProjectChecksResponse> {
  if (bin === undefined) return { available: false, config: {}, errors: [] };
  try {
    // A config with errors exits with a failure and still prints them.
    const { stdout } = await run(bin, ["config", "get", "--repo", repo, "--json"]);
    const { repo: config, errors } = ConfigOutputSchema.parse(JSON.parse(stdout));
    return { available: true, config, errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { available: false, config: {}, errors: [message] };
  }
}

/** Throws pi-check's own message when it refuses the rules. */
export async function writeProjectChecks({
  bin,
  repo,
  config,
}: {
  bin: string;
  repo: string;
  config: ProjectChecksView;
}): Promise<ProjectChecksResponse> {
  const values = JSON.stringify(config);
  const { failed, stderr } = await run(bin, ["config", "set", "--repo", repo, "--values", values]);
  if (failed) throw new Error(stderr.trim() || "pi-check could not save the rules");
  return readProjectChecks({ bin, repo });
}
