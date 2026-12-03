// SPDX-License-Identifier: MIT
// Copyright (c) 2026 tomooshi. License text: ./LICENSE.
// source: @tomooshi/condensed-milk-pi@1.14.0 filters/dup-calls.ts
// changes: `callKey` takes the command line instead of reading `bash` arguments itself (canopy
//   reads it with `commandOf`, so `bash` and `run` calls of the same command share a key);
//   `read` arguments are read without casts; `note` returns whether the call was a duplicate.
/**
 * Duplicate-call counters (CM-ADR-008 §9, telemetry schema 6).
 *
 * A command or read call is a duplicate when the same call ran earlier in the session. The
 * tracker counts calls and duplicates before the first mask of the session and after it. A
 * higher rate after the mask is the sign of an agent that runs things again because their output
 * was masked. Only counts leave the tracker; it keeps a hash of each call.
 */
import { createHash } from "node:crypto";

/** arbitrary: call keys kept per session, 16 hex characters each (about
 *  2 MB). The longest session on record has 7,231 calls. Past the bound the
 *  oldest key is forgotten, so a very old call can be counted as new. */
export const KEYS_MAX = 20_000;

export type DupCounts = {
  calls_before_mask: number;
  dup_calls_before_mask: number;
  calls_after_mask: number;
  dup_calls_after_mask: number;
};

function field(input: unknown, key: string): unknown {
  if (typeof input !== "object" || input === null) return undefined;
  return Object.getOwnPropertyDescriptor(input, key)?.value;
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

/**
 * Hash of one call: `command` is the call's command line when the tool runs one. A `read` call
 * keys on its path and range. Null for any other call, or a read without a path.
 */
export function callKey(input: {
  readonly toolName: string;
  readonly args: unknown;
  readonly command: string | undefined;
}): string | null {
  if (input.command !== undefined && input.command.length > 0) {
    return hash(`bash\u0000${input.command}`);
  }
  if (input.toolName !== "read") return null;
  const path = field(input.args, "path");
  if (typeof path !== "string" || path.length === 0) return null;
  const offset = field(input.args, "offset") ?? "";
  const limit = field(input.args, "limit") ?? "";
  return hash(`read\u0000${path}\u0000${String(offset)}\u0000${String(limit)}`);
}

export type DupTracker = {
  /** Count one call and return whether it repeats an earlier one; a null key is ignored (false). */
  readonly note: (key: string | null) => boolean;
  /** The session has had its first mask. */
  readonly markMasked: () => void;
  readonly masked: () => boolean;
  readonly counts: () => DupCounts;
};

function zeroCounts(): DupCounts {
  return {
    calls_before_mask: 0,
    dup_calls_before_mask: 0,
    calls_after_mask: 0,
    dup_calls_after_mask: 0,
  };
}

export function newDupTracker(): DupTracker {
  const seen = new Set<string>();
  let masked = false;
  const counts = zeroCounts();
  return {
    note(key) {
      if (key === null) return false;
      const duplicate = seen.has(key);
      if (masked) {
        counts.calls_after_mask++;
        if (duplicate) counts.dup_calls_after_mask++;
      } else {
        counts.calls_before_mask++;
        if (duplicate) counts.dup_calls_before_mask++;
      }
      if (duplicate) return true;
      seen.add(key);
      if (seen.size > KEYS_MAX) {
        const oldest = seen.values().next();
        if (oldest.done !== true) seen.delete(oldest.value);
      }
      return false;
    },
    markMasked() {
      masked = true;
    },
    masked: () => masked,
    counts: () => ({ ...counts }),
  };
}
