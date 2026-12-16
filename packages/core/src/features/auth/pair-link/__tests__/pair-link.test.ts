import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAIRING_TOKEN_MINUTES } from "@pi-canopy/shared/devices/pairing";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type OpenedAuth, openAuth } from "../../create-auth";
import { OWNER_EMAIL } from "../../owner-email";
import { loadOrCreateAuthSecret } from "../../secret";
import { mintPairLink, renderPairLinkForTerminal, writePairQr } from "../pair-link";

const ORIGIN = "https://box.tail.ts.net";
/** `qrcode`'s `small` terminal renderer draws with half-height blocks. */
const QR_BLOCKS = /[▀▄█]/;

let dir: string;
let opened: OpenedAuth | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-pair-link-"));
});

afterEach(async () => {
  opened?.close();
  opened = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<OpenedAuth> {
  const secret = await loadOrCreateAuthSecret({ path: join(dir, "auth-secret") });
  opened = await openAuth({
    path: join(dir, "auth.sqlite"),
    secret,
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    log: pino({ level: "silent" }),
  });
  return opened;
}

const LINK = {
  url: `${ORIGIN}/pair#ott=abc123`,
  expiresAt: new Date("2026-12-01T10:05:00.000Z"),
};

describe("mintPairLink", () => {
  it("mints a /pair link at the origin, creating the owner on a fresh auth.sqlite", async () => {
    const auth = await boot();
    // The real clock: better-auth checks the one-time token against it, so a fixed past time
    // makes the token expired.
    const now = Date.now();
    const link = await mintPairLink({ opened: auth, origin: ORIGIN, now: () => now });

    const url = new URL(link.url);
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/pair");
    expect(new URLSearchParams(url.hash.slice(1)).get("ott")).toMatch(/.+/);
    expect(link.expiresAt.getTime()).toBe(now + PAIRING_TOKEN_MINUTES * 60 * 1000);
    const { internalAdapter } = await auth.auth.$context;
    expect(await internalAdapter.findUserByEmail(OWNER_EMAIL)).not.toBeNull();
  });
});

describe("renderPairLinkForTerminal", () => {
  it("shows the URL, its expiry, and a QR code", async () => {
    const text = await renderPairLinkForTerminal(LINK);
    expect(text).toContain(LINK.url);
    expect(text).toContain("2026-12-01T10:05:00.000Z");
    expect(text).toMatch(QR_BLOCKS);
  });
});

describe("writePairQr", () => {
  function out(isTTY: boolean | undefined) {
    const chunks: string[] = [];
    return {
      chunks,
      stream: {
        ...(isTTY === undefined ? {} : { isTTY }),
        write: (chunk: string) => chunks.push(chunk),
      },
    };
  }

  it("writes the QR code, without the URL, to a terminal", async () => {
    const tty = out(true);
    expect(await writePairQr({ url: LINK.url, out: tty.stream })).toBe(true);
    const written = tty.chunks.join("");
    expect(written).toMatch(QR_BLOCKS);
    expect(written).not.toContain("ott=");
  });

  it("writes nothing when the output is not a terminal", async () => {
    for (const isTTY of [false, undefined]) {
      const pipe = out(isTTY);
      expect(await writePairQr({ url: LINK.url, out: pipe.stream })).toBe(false);
      expect(pipe.chunks).toEqual([]);
    }
  });
});
