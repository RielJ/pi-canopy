/**
 * Puts preview ports on the tailnet with Tailscale Serve: `https://<host>:<port>/`, open to tailnet
 * devices only, never Funnel. Refuses every port outside the preview range, so it cannot touch
 * what the user serves himself.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const TIMEOUT_MS = 15_000;

/** Runs the Tailscale CLI with these arguments and returns stdout; throws on failure. */
export type TailscaleRun = (args: readonly string[]) => Promise<string>;

export const tailscaleCli: TailscaleRun = async (args) => {
  const { stdout } = await run("tailscale", [...args], { timeout: TIMEOUT_MS });
  return stdout;
};

/** Inclusive. */
export type PortRange = { readonly from: number; readonly to: number };

/** `config.json` `previewPorts` when it is not set. */
export const DEFAULT_PREVIEW_PORTS: PortRange = { from: 7431, to: 7438 };

export function inRange(port: number, { from, to }: PortRange): boolean {
  return port >= from && port <= to;
}

/** The host to publish on: `publicOrigin`'s when it is a `*.ts.net` name, else null. */
export function tailnetHostOf(publicOrigin: string | null): string | null {
  if (publicOrigin === null) return null;
  const { hostname } = new URL(publicOrigin);
  return hostname.endsWith(".ts.net") ? hostname : null;
}

/** `tailscale serve status --json`; `{}` when nothing is served. */
const ServeStatusSchema = z.object({ TCP: z.record(z.string(), z.unknown()).nullish() });

export interface TailscaleServe {
  /** Publishes the proxy on `127.0.0.1:<port>` under the same port. */
  publish(port: number): Promise<void>;
  /** Turns the port off when it is on. */
  unpublish(port: number): Promise<void>;
}

export function createTailscaleServe({
  ports,
  cli = tailscaleCli,
}: {
  ports: PortRange;
  cli?: TailscaleRun;
}): TailscaleServe {
  const guarded = async (port: number, args: readonly string[]): Promise<string> => {
    if (!inRange(port, ports)) {
      throw new Error(`port ${port} is outside previewPorts ${ports.from}-${ports.to}`);
    }
    try {
      return await cli(args);
    } catch (error) {
      throw new Error(`tailscale serve failed: ${reasonOf(error)}`, { cause: error });
    }
  };
  return {
    async publish(port) {
      await guarded(port, ["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`]);
    },
    async unpublish(port) {
      // `off` fails for a port that is not served.
      const status: unknown = JSON.parse(await guarded(port, ["serve", "status", "--json"]));
      if (ServeStatusSchema.parse(status).TCP?.[String(port)] === undefined) return;
      await guarded(port, ["serve", `--https=${port}`, "off"]);
    },
  };
}

/** The first line the CLI printed on stderr, else the error's own. */
function reasonOf(error: unknown): string {
  const stderr =
    typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr) : "";
  const text = stderr.trim() || (error instanceof Error ? error.message : String(error));
  return text.trim().split("\n", 1)[0] ?? "";
}
