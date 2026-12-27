import type { PairAddressResult } from "@pi-canopy/shared/devices/pairing";
import { BOOT_HEADER, BOOT_ID } from "@/app/web-app";

const DEFAULT_TIMEOUT_MS = 3_000;

/**
 * What answers at `origin`, asked from this machine. `GET /healthz` names the server process that
 * answers, so another server at the address, or an older canopy, does not pass for this one. The
 * request carries no cookie, token or pairing link: whoever answers may be a stranger.
 */
export async function checkAddress({
  origin,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: {
  origin: string;
  timeoutMs?: number;
}): Promise<PairAddressResult> {
  try {
    const response = await fetch(new URL("/healthz", origin), {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Only the header counts, so a body that never ends holds nothing up.
    void response.body?.cancel().catch(() => {});
    return response.headers.get(BOOT_HEADER) === BOOT_ID ? "this_server" : "other_server";
  } catch {
    // Refused, unknown host, bad certificate or too slow: a phone gets no page from it either.
    return "no_answer";
  }
}
