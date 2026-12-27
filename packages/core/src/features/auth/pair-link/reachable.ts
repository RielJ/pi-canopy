/**
 * Whether another device can open a link at `origin`. A loopback origin (the default
 * `http://127.0.0.1:7420`) only reaches the server's own machine, so a phone that scans its QR
 * code gets nowhere. An unspecified bind address (`0.0.0.0`, `[::]`) is not a host a phone can
 * open either. Anything else (a LAN address, a Tailscale name, an https `publicUrl`) counts as
 * reachable; this does not probe the network (`check-address.ts` does).
 */
export function isReachableOrigin(origin: string): boolean {
  // `URL` normalises the host: lowercase, IPv4 shorthand (`127.1`) to dotted quads, IPv6 to its
  // compressed form in brackets, and IPv4-mapped IPv6 to hex (`[::ffff:7f00:1]`).
  const { hostname } = new URL(origin);
  return !isLoopbackHostname(hostname) && !UNSPECIFIED.has(hostname);
}

const UNSPECIFIED = new Set(["0.0.0.0", "[::]"]);

const IPV4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
/** `::ffff:127.x.y.z` as `URL` writes it: `[::ffff:7fxx:yyzz]`. */
const MAPPED_IPV4_LOOPBACK = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/;

/** Whether `hostname`, as `URL` normalises it, names this machine's loopback. */
export function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    IPV4_LOOPBACK.test(hostname) ||
    MAPPED_IPV4_LOOPBACK.test(hostname)
  );
}
