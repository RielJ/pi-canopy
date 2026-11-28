import { formatDistanceStrict } from "date-fns";

/** Built once: constructing an `Intl.DateTimeFormat` is costly and the options never change. */
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** "just now", "5m", "3h", "2d", then a short date. Compact for a phone-width row. */
export function formatRelativeTime(at: number, now: number): string {
  const seconds = Math.round((now - at) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 7 * 24 * 3600) {
    return formatDistanceStrict(at, now, { roundingMethod: "floor" })
      .replace(/ minutes?/, "m")
      .replace(/ hours?/, "h")
      .replace(/ days?/, "d")
      .replace(/ seconds?/, "s");
  }
  return SHORT_DATE.format(at);
}
