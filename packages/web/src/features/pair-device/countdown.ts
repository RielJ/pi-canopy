/**
 * Time left until a pairing link expires, as `m:ss` ("4:32"), rounded up so the last second reads
 * `0:01`, not `0:00`. Zero or less reads `0:00`.
 */
export function formatCountdown(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
