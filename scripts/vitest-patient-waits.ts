/**
 * Setup file: `vi.waitFor` waits up to 5 s unless the call sets its own timeout. The default of 1 s
 * failed a different few tests in every full run on a busy machine. A wait ends as soon as its
 * condition holds, so passing tests take no longer. Vitest has no config option for this.
 */
import { vi } from "vitest";

const TIMEOUT_MS = 5_000;

const waitFor = vi.waitFor;

/** Files share their worker (`isolate: false`), so this file can run again on a patched `vi`. */
if (waitFor.name !== "patientWaitFor") {
  vi.waitFor = function patientWaitFor(callback, options) {
    return waitFor(
      callback,
      typeof options === "number" ? options : { timeout: TIMEOUT_MS, ...options },
    );
  };
}
