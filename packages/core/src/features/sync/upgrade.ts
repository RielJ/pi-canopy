/**
 * Who may open a socket, `/ws` or `/ws/shells/<id>` (spec §5.5, §8, AC-8). The checks run on the
 * HTTP upgrade request, before a socket exists, in the order the HTTP app uses: Host (DNS-rebinding
 * guard), then `Origin` against the trusted origins and the origin the request was sent to (a
 * browser always sends it on a WebSocket handshake; a missing one is refused too, so a non-browser
 * client must name one), then the better-auth session from the cookie or a `Bearer` token.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { CanopyAuth } from "@/features/auth/create-auth";
import { type AuthSession, getSessionFromRequest } from "@/features/auth/session";

export const WS_PATH = "/ws";

/**
 * Compresses what a browser takes compressed: a transcript or a shell's history shrinks several
 * times, which a phone's network feels. Small messages (a key, a streamed token) go as they are.
 */
export const WS_COMPRESSION = { threshold: 1024 } as const;

export type UpgradeDecision =
  | {
      readonly kind: "accept";
      readonly session: AuthSession;
      readonly setCookie: readonly string[];
    }
  | { readonly kind: "refuse"; readonly status: 401 | 403 | 404; readonly reason: string };

/** Answers the upgrade with a plain HTTP error; no socket opens. */
export function refuseUpgrade(
  socket: Duplex,
  { status, reason }: Extract<UpgradeDecision, { kind: "refuse" }>,
): void {
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      "Connection: close\r\n" +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(reason)}\r\n\r\n${reason}`,
  );
}

/** The request's headers as a Fetch `Headers`, repeated headers joined as Node joins them. */
export function headersOf(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  return headers;
}

/** Hostname of a Host header (`127.0.0.1:7420` → `127.0.0.1`, `[::1]:80` → `::1`), or undefined. */
function hostnameOf(host: string | undefined): string | undefined {
  if (host === undefined || host === "") return undefined;
  try {
    const { hostname } = new URL(`http://${host}`);
    return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  } catch {
    return undefined;
  }
}

/** The path of a request URL without its query, or undefined if it does not parse. */
export function pathOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return undefined;
  }
}

/** The caller has matched the path. */
export async function decideUpgrade({
  req,
  auth,
  allowedHosts,
  trustedOrigins,
}: {
  req: IncomingMessage;
  auth: CanopyAuth;
  allowedHosts: ReadonlySet<string>;
  trustedOrigins: ReadonlySet<string>;
}): Promise<UpgradeDecision> {
  const host = hostnameOf(req.headers.host);
  if (host === undefined || !allowedHosts.has(host)) {
    return { kind: "refuse", status: 403, reason: "Host not allowed" };
  }
  const origin = req.headers.origin;
  // The origin the request was sent to is this app's own, as in the API's check. On `port: 0` it is
  // the only way to know it: `trustedOrigins` cannot name the port.
  const own = `http://${req.headers.host}`;
  if (origin === undefined || !(trustedOrigins.has(origin) || origin === own)) {
    return { kind: "refuse", status: 403, reason: "Origin not allowed" };
  }
  const { session, setCookie } = await getSessionFromRequest({ auth, headers: headersOf(req) });
  if (session === null) return { kind: "refuse", status: 401, reason: "Unauthorized" };
  return { kind: "accept", session, setCookie };
}
