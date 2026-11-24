import { ApiRequestError, errorMessage } from "@/lib/api/errors";

/**
 * Shown when better-auth rejects the pair link's token. better-auth 1.7.27 answers
 * `POST /api/auth/one-time-token/verify` with 400 `{ "message": "Invalid token" }` for a used,
 * expired, or garbage token alike, so the text cannot tell them apart. 401 is handled the same way
 * in case a later version moves to it.
 */
export const REJECTED_PAIR_LINK_TEXT =
  "This pair link was already used, has expired, or is not a pi-canopy link. Each link works once and expires after a few minutes.";

/** The text the pair page shows when verifying the token fails. */
export function pairErrorText(error: unknown): string {
  if (
    error instanceof ApiRequestError &&
    (error.failure.kind === "http" || error.failure.kind === "api") &&
    (error.failure.status === 400 || error.failure.status === 401)
  ) {
    return REJECTED_PAIR_LINK_TEXT;
  }
  return `${errorMessage(error)} Pair links work once and expire after a few minutes.`;
}
