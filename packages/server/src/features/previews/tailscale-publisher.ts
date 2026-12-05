/**
 * Puts preview proxy ports on the tailnet with Tailscale Serve (client 1.104.7 checked):
 *
 * - publish: `tailscale serve --bg --https=<port> http://127.0.0.1:<port>` gives
 *   `https://<host>:<port>/`, reachable only from tailnet devices. Never Funnel.
 * - unpublish: `tailscale serve --https=<port> off`.
 * - cleanup: entries a crashed server left. Only entries in the preview range whose single
 *   handler proxies to the same loopback port, the shape publish writes, are turned off; anything
 *   the user set up by hand stays.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { PreviewPublisher } from "./proxy-gateway";

const execFileAsync = promisify(execFile);
const CLI_TIMEOUT_MS = 15_000;

/** Runs the Tailscale CLI with these arguments and returns stdout; throws on failure. */
export type TailscaleRun = (args: readonly string[]) => Promise<string>;

function cliRun(binary = "tailscale"): TailscaleRun {
  return async (args) => {
    const { stdout } = await execFileAsync(binary, [...args], { timeout: CLI_TIMEOUT_MS });
    return stdout;
  };
}

const ServeStatusSchema = z.object({
  Web: z
    .record(
      z.string(),
      z.object({
        Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })).optional(),
      }),
    )
    .nullish(),
});

export type TailscalePublisher = PreviewPublisher & {
  /** Turns off what an earlier server published in the range; returns the ports it cleared. */
  cleanup(range: { from: number; to: number }): Promise<number[]>;
};

/** The tailnet host to publish on: the `publicUrl` host when it is a `*.ts.net` name. */
export function tailnetHostOf(publicOrigin: string | null): string | null {
  if (publicOrigin === null) return null;
  const { hostname } = new URL(publicOrigin);
  return hostname.endsWith(".ts.net") ? hostname : null;
}

export function createTailscalePublisher({
  host,
  run = cliRun(),
}: {
  host: string;
  run?: TailscaleRun;
}): TailscalePublisher {
  const target = (port: number) => `http://127.0.0.1:${port}`;
  return {
    async publish(port) {
      try {
        await run(["serve", "--bg", `--https=${port}`, target(port)]);
      } catch (err) {
        throw new Error(`tailscale serve failed: ${firstLine(err)}`, { cause: err });
      }
      return `https://${host}:${port}/`;
    },
    async unpublish(port) {
      await run(["serve", `--https=${port}`, "off"]);
    },
    async cleanup({ from, to }) {
      const status = ServeStatusSchema.parse(JSON.parse(await run(["serve", "status", "--json"])));
      const cleared: number[] = [];
      for (const [key, web] of Object.entries(status.Web ?? {})) {
        const match = /^(.+):(\d+)$/.exec(key);
        if (match === null || match[1] !== host) continue;
        const port = Number(match[2]);
        if (port < from || port > to) continue;
        const handlers = Object.entries(web.Handlers ?? {});
        const ours =
          handlers.length === 1 &&
          handlers[0]?.[0] === "/" &&
          handlers[0][1].Proxy === target(port);
        if (!ours) continue;
        await run(["serve", `--https=${port}`, "off"]);
        cleared.push(port);
      }
      return cleared;
    },
  };
}

function firstLine(err: unknown): string {
  const stderr =
    typeof err === "object" && err !== null && "stderr" in err ? String(err.stderr) : "";
  const message = err instanceof Error ? err.message : String(err);
  const text = stderr.trim() === "" ? message : stderr;
  return text.trim().split("\n", 1)[0] ?? "";
}
