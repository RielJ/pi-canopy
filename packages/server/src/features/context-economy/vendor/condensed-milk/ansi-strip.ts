// SPDX-License-Identifier: MIT
// Copyright (c) 2026 tomooshi. License text: ./LICENSE.
// source: @tomooshi/condensed-milk-pi@1.14.0 filters/ansi-strip.ts
/**
 * ANSI escape code stripper.
 * Runs on ALL bash output before other filters.
 * Zero information loss — purely cosmetic codes that waste tokens.
 *
 * Ported from MasuRii/pi-rtk-optimizer techniques/ansi.ts
 */

// pi-canopy: ANSI escape sequences are control characters by definition.
// oxlint-disable no-control-regex
export function stripAnsi(text: string): string {
  if (!text.includes("\x1b")) return text;
  return text
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/\x1b\][0-9;]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}
