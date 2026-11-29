/**
 * A short "Browser on Device" label from a user agent, like "Safari on iPhone".
 *
 * Best effort on purpose: the proven parsers (ua-parser-js, bowser) are 10–20 kB minified for a
 * label nobody acts on, and adding one means a lockfile change. The owner pairs a handful of
 * their own devices, so the common browsers and platforms are enough. When only one part is known the label is that part alone ("Firefox", "Linux"),
 * and with neither it is "Unknown device", never a wrong guess.
 */

/** First match wins, so the order matters: Edge and Opera also say "Chrome", Chrome says "Safari". */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\b(?:OPR|OPiOS|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
  [/\b(?:iPhone|iPad|iPod)\b.*\bAppleWebKit\//, "Safari"],
  [/^curl\//, "curl"],
  [/\bnode\b|^undici\b/i, "Node.js"],
];

/** iPad on iPadOS 13+ reports "Macintosh"; touch support is not in the UA, so it reads as Mac. */
const DEVICES: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\biPod\b/, "iPod"],
  [/\bAndroid\b.*\bMobile\b/, "Android phone"],
  [/\bAndroid\b/, "Android tablet"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMacintosh\b|\bMac OS X\b/, "Mac"],
  [/\bWindows\b/, "Windows"],
  [/\bLinux\b/, "Linux"],
];

function firstMatch(table: readonly (readonly [RegExp, string])[], ua: string): string | null {
  for (const [pattern, label] of table) {
    if (pattern.test(ua)) return label;
  }
  return null;
}

export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent?.trim() ?? "";
  if (ua === "") return "Unknown device";
  const browser = firstMatch(BROWSERS, ua);
  const device = firstMatch(DEVICES, ua);
  if (browser !== null && device !== null) return `${browser} on ${device}`;
  return browser ?? device ?? "Unknown device";
}
