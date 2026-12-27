import { type PairAddressResult, PAIRING_TOKEN_MINUTES } from "@pi-canopy/shared/devices/pairing";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";

/** How long a minted link lives: the server's OTT lifetime. */
const PAIR_LINK_TTL_MS = PAIRING_TOKEN_MINUTES * 60_000;

export interface PairLinkMockOptions {
  /** `reachable` in every mint. Default true, so the dev app shows the QR code. */
  reachable?: boolean;
  /** How long each link lives. Default {@link PAIRING_TOKEN_MINUTES}. */
  ttlMs?: number;
  /** How many of the next mints answer 500, to show the error state. Default 0. */
  failures?: number;
  /** `localOrigin` in every mint: where the server listens. Default the page's origin. */
  localOrigin?: string;
  /** What answers at the link's address, or `pending` for a check that never ends. Default `this_server`. */
  address?: PairAddressResult | "pending";
}

export interface PairLinkMockState {
  reachable: boolean;
  ttlMs: number;
  failures: number;
  localOrigin: string | undefined;
  address: PairAddressResult | "pending";
  /** How many links were minted (`POST /api/pair-links` calls that succeeded). */
  mints: number;
}

export function pairLinkMockState(options: PairLinkMockOptions = {}): PairLinkMockState {
  return {
    reachable: options.reachable ?? true,
    ttlMs: options.ttlMs ?? PAIR_LINK_TTL_MS,
    failures: options.failures ?? 0,
    localOrigin: options.localOrigin,
    address: options.address ?? "this_server",
    mints: 0,
  };
}

/**
 * `POST /api/pair-links`: a new link on every call, on the page's origin, so the response schema
 * (`CreatePairLinkResponseSchema`) checks the shape. The token is a counter, not a secret.
 */
export function pairLinkHandlers({
  state,
  wait,
}: {
  state: PairLinkMockState;
  wait: () => Promise<void>;
}): AnyHandler[] {
  return [
    mockContractRoute("createPairLink", async () => {
      await wait();
      if (state.failures > 0) {
        state.failures -= 1;
        return mockError({
          status: 500,
          code: "internal",
          message: "Could not make a pairing link.",
        });
      }
      state.mints += 1;
      return {
        url: `${window.location.origin}/pair#ott=mock-pair-${state.mints}`,
        expiresAt: new Date(Date.now() + state.ttlMs).toISOString(),
        reachable: state.reachable,
        localOrigin: state.localOrigin ?? window.location.origin,
      };
    }),
    mockContractRoute("checkPairAddress", async () => {
      await wait();
      if (state.address === "pending") return new Promise<never>(() => {});
      return { origin: window.location.origin, result: state.address };
    }),
  ];
}
