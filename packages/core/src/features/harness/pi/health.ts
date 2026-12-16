/**
 * The two reasons pi is unavailable that canopy can see without opening a session (HP-2, FH-1):
 * no pi SDK to load, and no credentials. A host that fails to start is the third, in `PiHarness`.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Models } from "@earendil-works/pi-ai";
import type { ReleaseChoice } from "@pi-canopy/host/protocol/release";
import { z } from "zod";
import type { HealthReport } from "../port/harness";

type Unavailable = Extract<HealthReport, { readonly kind: "unavailable" }>;

const NOT_INSTALLED_HINT =
  "Install pi from https://pi.dev, then restart canopy. Canopy runs the pi you installed, or the copy it bundles.";
const LOGGED_OUT_HINT =
  "Run `pi` in a terminal and use /login, or set a provider API key such as ANTHROPIC_API_KEY, then retry.";

/** True when the SDK canopy bundles resolves. */
function bundledSdkPresent(): boolean {
  try {
    return existsSync(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
  } catch {
    return false;
  }
}

/**
 * `release` is what a new host would load. An installed release must still have its SDK; a bundled
 * one must still resolve. Either missing means there is no pi to run.
 */
export function checkInstalled(release: ReleaseChoice): Unavailable | undefined {
  const present = release.source === "installed" ? existsSync(release.entry) : bundledSdkPresent();
  if (present) return undefined;
  return {
    kind: "unavailable",
    reason:
      release.source === "installed"
        ? `pi ${release.version} is selected but its files are missing in ${release.releaseDir}.`
        : "pi is not installed: no installed release and no bundled copy was found.",
    fixHint: NOT_INSTALLED_HINT,
  };
}

const Settings = z.looseObject({
  packages: z.array(z.unknown()).optional(),
  extensions: z.array(z.unknown()).optional(),
});

/**
 * True when pi may have providers canopy cannot list from outside a session: a `models.json`, an
 * extension or a package. Their auth lives in pi, so credentials seen from outside prove nothing.
 */
async function hasCustomProviders(agentDir: string): Promise<boolean> {
  if (existsSync(join(agentDir, "models.json"))) return true;
  const extensions = await readdir(join(agentDir, "extensions")).catch(() => []);
  if (extensions.length > 0) return true;
  const text = await readFile(join(agentDir, "settings.json"), "utf8").catch(() => undefined);
  if (text === undefined) return false;
  try {
    const settings = Settings.safeParse(JSON.parse(text));
    return (
      settings.success &&
      ((settings.data.packages?.length ?? 0) > 0 || (settings.data.extensions?.length ?? 0) > 0)
    );
  } catch {
    return false;
  }
}

/**
 * pi is logged out when no built-in provider has credentials (`auth.json` or its env variable) and
 * nothing in pi's config could add a provider of its own.
 */
export async function checkLoggedIn(args: {
  readonly models: Pick<Models, "getAvailable">;
  readonly agentDir: string;
}): Promise<Unavailable | undefined> {
  if (await hasCustomProviders(args.agentDir)) return undefined;
  const available = await args.models.getAvailable().catch(() => []);
  if (available.length > 0) return undefined;
  return {
    kind: "unavailable",
    reason: "pi is logged out: no provider has credentials.",
    fixHint: LOGGED_OUT_HINT,
  };
}
