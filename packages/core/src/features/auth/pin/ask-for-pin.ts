/**
 * Asks for a new PIN on the terminal, twice, without showing it. With stdin piped it reads the PIN
 * from there. The PIN is never an argument: the shell history and `ps` would keep it.
 */
import { text } from "node:stream/consumers";
import { PinSchema } from "./pin-store";

/** The PIN, or null when the user cancelled. Not validated when it came from a pipe. */
export async function askForPin(): Promise<string | null> {
  if (!process.stdin.isTTY) return (await text(process.stdin)).trim();
  // Loaded here, so the other commands start without it.
  const { isCancel, password } = await import("@clack/prompts");
  const pin = await password({
    message: "New PIN (at least 6 digits)",
    validate: (value) => PinSchema.safeParse(value ?? "").error?.issues[0]?.message,
  });
  if (isCancel(pin)) return null;
  const again = await password({
    message: "Type it again",
    validate: (value) => (value === pin ? undefined : "The two PINs differ."),
  });
  return isCancel(again) ? null : pin;
}
