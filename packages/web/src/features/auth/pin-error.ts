import type { PinSignInResult } from "./auth-api";

function waitText(seconds: number): string {
  if (seconds < 60) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** The text under the PIN box after a try, or null when there is nothing to say. */
export function pinErrorText({
  data,
  isError,
}: {
  data: PinSignInResult | undefined;
  isError: boolean;
}): string | null {
  if (isError) return "Couldn't sign in. Try again.";
  if (data === undefined || data.kind === "signed-in") return null;
  const wait = waitText(data.retryAfterSeconds);
  if (data.kind === "locked") return `Too many wrong PINs. Try again in ${wait}.`;
  return data.retryAfterSeconds === 0 ? "Wrong PIN." : `Wrong PIN. Try again in ${wait}.`;
}
