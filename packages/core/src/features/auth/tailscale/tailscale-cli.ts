/**
 * The two Tailscale facts Tailscale sign-in needs, read through the `tailscale` CLI (1.104.7 checked):
 * - `tailscale whois --json <ip>`: the node and user behind a tailnet IP. Serve sets
 *   `X-Forwarded-For` to the caller's tailnet IP (`ipn/ipnlocal/serve.go`, `addProxyForwardedHeaders`).
 * - `tailscale status --json`: this machine's own tailnet IPs; a whois of one names the owner login.
 *
 * The CLI, not the LocalAPI socket: the macOS Standalone app's LocalAPI needs a per-user token the
 * CLI already knows how to find.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);

/** How long one CLI call may take before it counts as "no answer". */
export const TAILSCALE_CLI_TIMEOUT_MS = 5_000;

/** A tailnet device as Tailscale reports it. */
export type TailscaleNode = {
  /** `Node.StableID`: survives renames and IP changes. */
  readonly nodeId: string;
  /** `Hostinfo.Hostname` (the name the device reports), else `ComputedName`. */
  readonly name: string;
  /** `UserProfile.LoginName` of the device's user, e.g. `alice@example.com`. */
  readonly login: string;
  /** True for a tagged device: it has no user identity, and Serve sends it no login header. */
  readonly tagged: boolean;
};

/** Looks up the device behind a tailnet IP; null when Tailscale does not know the IP. */
export type Whois = (ip: string) => Promise<TailscaleNode | null>;

const WhoisSchema = z.object({
  Node: z.object({
    StableID: z.string().min(1),
    ComputedName: z.string(),
    Tags: z.array(z.string()).nullish(),
    Hostinfo: z.object({ Hostname: z.string().nullish() }).nullish(),
  }),
  UserProfile: z.object({ LoginName: z.string().min(1) }),
});

const StatusSchema = z.object({
  Self: z.object({ TailscaleIPs: z.array(z.string()).min(1) }),
});

/** Parse `tailscale whois --json` output. Exported for tests. */
export function parseWhois(stdout: string): TailscaleNode {
  const { Node, UserProfile } = WhoisSchema.parse(JSON.parse(stdout));
  const hostname = Node.Hostinfo?.Hostname;
  return {
    nodeId: Node.StableID,
    name:
      hostname === undefined || hostname === null || hostname === "" ? Node.ComputedName : hostname,
    login: UserProfile.LoginName,
    tagged: (Node.Tags ?? []).length > 0,
  };
}

/** {@link Whois} through `<binary> whois --json <ip>`. A failed or unknown lookup is null. */
export function cliWhois({ binary = "tailscale" }: { binary?: string } = {}): Whois {
  return async (ip) => {
    try {
      const { stdout } = await run(binary, ["whois", "--json", ip], {
        timeout: TAILSCALE_CLI_TIMEOUT_MS,
      });
      return parseWhois(stdout);
    } catch {
      return null;
    }
  };
}

/**
 * The login this machine is signed in to Tailscale with: a whois of its own first tailnet IP.
 * Throws when Tailscale is not running or not signed in.
 */
export async function ownTailscaleLogin({
  binary = "tailscale",
}: { binary?: string } = {}): Promise<string> {
  const { stdout } = await run(binary, ["status", "--json"], { timeout: TAILSCALE_CLI_TIMEOUT_MS });
  const ip = StatusSchema.parse(JSON.parse(stdout)).Self.TailscaleIPs[0];
  if (ip === undefined) throw new Error("tailscale status lists no IP for this machine");
  const node = await cliWhois({ binary })(ip);
  if (node === null) throw new Error(`tailscale whois ${ip} failed`);
  return node.login;
}
