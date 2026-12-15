/**
 * The host process holds pi SDK sessions for the canopy server and outlives server restarts.
 * The server refuses to attach to a host whose protocol version differs from its own: it drains
 * that host instead and starts a new one (option1-rewrite.md, slice 10).
 */
export const HOST_PROTOCOL_VERSION = 1;

/**
 * The pi releases the host is tested against. An installed release outside this range is not
 * loaded: the host falls back to the bundled SDK and Settings says so (option1-rewrite.md, R1).
 */
export const TESTED_PI_RANGE = ">=1.10.0 <1.11.0";

/** The SDK version in this package's `dependencies`: what a host runs when it cannot use the installed release. */
export const BUNDLED_PI_VERSION = "1.10.0";
