/**
 * Who is calling, according to Tailscale Serve. A request counts as a known tailnet device only
 * when every check passes; anything missing or odd refuses (fail closed, the lesson of
 * gravedecay#149, where a missing login header was read as "local").
 *
 * What Serve guarantees (`ipn/ipnlocal/serve.go`, checked 2026-11-29, and tested on this setup):
 * it deletes client-sent `Tailscale-User-*` headers (any case, `_` or `-`) and sets
 * `Tailscale-User-Login` for untagged tailnet devices only; it sets `X-Forwarded-For` to the
 * caller's tailnet IP. What it does not guarantee: a process on the Serve machine can reach the
 * loopback port directly and send any headers. The owner accepted that (README, "Sign in with
 * Tailscale").
 */
import { isIP } from "node:net";
import type { TailscaleNode, Whois } from "./tailscale-cli";

export type TailscaleSignInPolicy = {
  /** The Host Serve forwards with: `publicUrl`'s host, e.g. `box.tailnet.ts.net` (port only if not 443). */
  readonly host: string;
  /** Logins allowed to sign in, lowercased. */
  readonly logins: ReadonlySet<string>;
  readonly whois: Whois;
};

export type RefusedReason =
  | "wrong-host"
  | "no-login"
  | "no-forwarded-for"
  | "unknown-node"
  | "tagged"
  | "login-mismatch"
  | "login-not-allowed";

export type TailscaleCaller =
  | { readonly kind: "device"; readonly node: TailscaleNode }
  | { readonly kind: "refused"; readonly reason: RefusedReason };

function refused(reason: RefusedReason): TailscaleCaller {
  return { kind: "refused", reason };
}

/** The tailnet device behind these request headers, or why it is refused. */
export async function resolveTailscaleCaller({
  headers,
  policy,
}: {
  headers: Headers;
  policy: TailscaleSignInPolicy;
}): Promise<TailscaleCaller> {
  if (headers.get("host")?.toLowerCase() !== policy.host) return refused("wrong-host");
  const login = headers.get("tailscale-user-login")?.trim().toLowerCase();
  if (login === undefined || login === "") return refused("no-login");
  // Serve sets exactly one IP; a list means another proxy appended to it.
  const ip = headers.get("x-forwarded-for")?.trim();
  if (ip === undefined || isIP(ip) === 0) return refused("no-forwarded-for");
  const node = await policy.whois(ip);
  if (node === null) return refused("unknown-node");
  if (node.tagged) return refused("tagged");
  if (node.login.toLowerCase() !== login) return refused("login-mismatch");
  if (!policy.logins.has(login)) return refused("login-not-allowed");
  return { kind: "device", node };
}
