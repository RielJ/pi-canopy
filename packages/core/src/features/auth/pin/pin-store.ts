/**
 * The owner's sign-in PIN and its wrong tries, in `auth.sqlite`, in a table better-auth does not
 * manage. `bun canopy pin` writes it and the running server reads it on every try, so a new PIN
 * works without a restart. Wrong tries are stored, so a restart does not hand out fresh ones.
 */
import type { DatabaseSync } from "node:sqlite";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { z } from "zod";

/** At least 6 digits. The upper bound only keeps a pasted file out of the hash. */
export const PinSchema = z.string().regex(/^\d{6,32}$/, "A PIN is 6 to 32 digits.");

/** Wrong tries before the first wait. */
export const FREE_PIN_TRIES = 5;
const FIRST_WAIT_MS = 30_000;
/** At this pace, guessing a 6-digit PIN takes years; a mistyped one costs the owner minutes. */
const LONGEST_WAIT_MS = 15 * 60_000;

/** How long the next try must wait after `failures` wrong ones in a row. */
export function pinWaitMs(failures: number): number {
  if (failures < FREE_PIN_TRIES) return 0;
  return Math.min(FIRST_WAIT_MS * 2 ** (failures - FREE_PIN_TRIES), LONGEST_WAIT_MS);
}

export type PinTry =
  | { readonly kind: "ok" }
  | { readonly kind: "not-set" }
  /** `waitMs` is 0 while there are free tries left. */
  | { readonly kind: "wrong"; readonly waitMs: number }
  | { readonly kind: "locked"; readonly waitMs: number };

export type PinStore = {
  isSet(): boolean;
  /** Replaces any PIN and forgets the wrong tries. `pin` must match {@link PinSchema}. */
  set(pin: string): Promise<void>;
  /** False when there was no PIN. */
  remove(): boolean;
  check(pin: string): Promise<PinTry>;
};

const PinRowSchema = z.object({
  hash: z.string(),
  failures: z.number(),
  locked_until: z.number(),
});

export function openPinStore({
  database,
  now = Date.now,
}: {
  database: DatabaseSync;
  now?: () => number;
}): PinStore {
  database.exec(`CREATE TABLE IF NOT EXISTS sign_in_pin (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    hash TEXT NOT NULL,
    failures INTEGER NOT NULL,
    locked_until INTEGER NOT NULL
  ) STRICT`);
  const find = database.prepare("SELECT hash, failures, locked_until FROM sign_in_pin");
  const replace = database.prepare(
    "INSERT OR REPLACE INTO sign_in_pin (id, hash, failures, locked_until) VALUES (1, ?, 0, 0)",
  );
  const count = database.prepare("UPDATE sign_in_pin SET failures = ?, locked_until = ?");
  const forgive = database.prepare(
    "UPDATE sign_in_pin SET failures = 0, locked_until = 0 WHERE hash = ?",
  );
  const clear = database.prepare("DELETE FROM sign_in_pin");

  const read = () => {
    const row = PinRowSchema.safeParse(find.get());
    return row.success ? row.data : undefined;
  };

  return {
    isSet: () => read() !== undefined,
    async set(pin) {
      replace.run(await hashPassword(PinSchema.parse(pin)));
    },
    remove: () => Number(clear.run().changes) > 0,
    async check(pin) {
      const row = read();
      if (row === undefined) return { kind: "not-set" };
      const left = row.locked_until - now();
      if (left > 0) return { kind: "locked", waitMs: left };
      // Counted as wrong before the slow hash runs, with no `await` in between, so many tries sent
      // at once cannot all pass the check above. A right PIN takes it back.
      const failures = row.failures + 1;
      const waitMs = pinWaitMs(failures);
      count.run(failures, waitMs === 0 ? 0 : now() + waitMs);
      if (!(await verifyPassword({ hash: row.hash, password: pin }))) {
        return { kind: "wrong", waitMs };
      }
      forgive.run(row.hash);
      return { kind: "ok" };
    },
  };
}
