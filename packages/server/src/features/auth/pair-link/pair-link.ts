/**
 * Pairing links outside the server composition, so `createServer` and a CLI (`pi-canopy pair`)
 * mint and print them the same way (spec §8). A link is a credential until used or expired: the
 * caller prints it once and never logs it anywhere else.
 */
import { toString as qrToString } from "qrcode";
import type { OpenedAuth } from "../create-auth";
import { ensureOwner, mintPairingLink, type PairingLink } from "../owner";

/**
 * A fresh single-use pairing link at `origin` for the owner of `opened`. The owner is created if
 * this is the first boot. `origin` comes from `appOrigin` (`app/config.ts`): `publicUrl` when set,
 * else `http://<bind>:<port>`.
 */
export async function mintPairLink({
  opened,
  origin,
  now,
}: {
  opened: Pick<OpenedAuth, "auth">;
  origin: string;
  now?: () => number;
}): Promise<PairingLink> {
  const owner = await ensureOwner(opened.auth);
  return mintPairingLink({
    auth: opened.auth,
    owner,
    origin,
    ...(now === undefined ? {} : { now }),
  });
}

/**
 * The link as a terminal QR code (`qrcode` 1.5.4, half-height block characters with ANSI colours),
 * ending in a newline. Only for a TTY.
 */
export function renderPairQr(url: string): Promise<string> {
  return qrToString(url, { type: "terminal", small: true });
}

/** Where {@link writePairQr} writes: `process.stdout` in the server. */
export type TerminalOut = {
  readonly isTTY?: boolean;
  write(chunk: string): unknown;
};

/**
 * Write the link's QR code to `out` when it is a terminal; otherwise write nothing (a pipe or a
 * log collector gets no block characters). Returns whether it wrote. Never goes through the logger.
 */
export async function writePairQr({
  url,
  out,
}: {
  url: string;
  out: TerminalOut;
}): Promise<boolean> {
  if (out.isTTY !== true) return false;
  out.write(await renderPairQr(url));
  return true;
}

/** The link for a terminal: the URL, when it expires, then its QR code. */
export async function renderPairLinkForTerminal(link: PairingLink): Promise<string> {
  const qr = await renderPairQr(link.url);
  return [
    "Pair a device: open this link, or scan the QR code with the phone's camera.",
    link.url,
    `Single use; expires ${link.expiresAt.toISOString()}.`,
    "",
    qr,
  ].join("\n");
}
