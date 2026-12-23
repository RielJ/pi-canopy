/**
 * Whether a request comes from the machine canopy runs on (spec SH-7). That machine may open shells
 * and may allow other devices to, so anything missing or odd counts as remote (fail closed).
 *
 * A loopback peer alone is not enough: `tailscale serve` and every other reverse proxy on this
 * machine also connect from loopback. A proxied request shows itself by a `Host` or `Origin` that
 * is not loopback, or by a forwarding header.
 *
 * What this cannot see: a proxy that rewrites `Host` to loopback and adds no forwarding header
 * (nginx without `proxy_set_header`), called by a client that also leaves out `Origin`. Such a
 * client must still be a paired device.
 */
import { isLoopbackHostname } from "../pair-link/reachable";

/** Headers only a proxy adds. Tailscale Serve sets the `x-forwarded-*` ones. */
const PROXY_HEADERS = [
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "tailscale-user-login",
] as const;

function isLoopbackAddress(address: string): boolean {
  const plain = address.toLowerCase().replace(/^::ffff:/, "");
  return plain === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(plain);
}

function isLoopbackUrl(url: string): boolean {
  try {
    return isLoopbackHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Whether these headers read like a browser on this machine that opened canopy at a loopback
 * address. They are the caller's to choose, so this decides nothing about trust on its own.
 */
export function isLoopbackRequest(headers: Headers): boolean {
  if (PROXY_HEADERS.some((name) => headers.has(name))) return false;
  const host = headers.get("host");
  if (host === null || !isLoopbackUrl(`http://${host}`)) return false;
  const origin = headers.get("origin");
  return origin === null || isLoopbackUrl(origin);
}

export function isLocalCaller({
  remoteAddress,
  headers,
}: {
  /** The socket's peer address; undefined when unknown, which counts as remote. */
  remoteAddress: string | undefined;
  headers: Headers;
}): boolean {
  if (remoteAddress === undefined || !isLoopbackAddress(remoteAddress)) return false;
  return isLoopbackRequest(headers);
}
