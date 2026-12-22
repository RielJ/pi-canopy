/**
 * Hosts outlive the server, so a host whose server never comes back has to end itself (F159). It
 * stops when its data folder is gone: no server can find it any more. It also stops when no server
 * has been connected for a while and its sessions do no work; they are saved in their files, and
 * the next server opens them in a new host.
 */
import { statSync } from "node:fs";

/** How often a host looks. A host whose data folder is gone stops within this time. */
export const ORPHAN_CHECK_MS = 30_000;
/** How long an idle host waits for a server. */
export const SERVER_AWAY_MS = 30 * 60_000;

export interface OrphanWatchOptions {
  dataDir: string;
  /** `Date.now()` from when no server has been connected; undefined while one is. */
  awaySince: () => number | undefined;
  /** Whether a session works. A working host stays, however long that takes. */
  isBusy: () => boolean;
  /** Called once, and the watch ends. */
  onOrphaned: () => void;
  log: (line: string) => void;
  checkMs?: number;
  awayMs?: number;
}

/** Returns a function that ends the watch. */
export function watchForOrphan(options: OrphanWatchOptions): () => void {
  const { dataDir, awaySince, isBusy, onOrphaned, log } = options;
  const { checkMs = ORPHAN_CHECK_MS, awayMs = SERVER_AWAY_MS } = options;
  let toldBusy = false;

  const reasonToStop = (): string | undefined => {
    if (isMissing(dataDir)) return `the data folder is gone: ${dataDir}`;
    const since = awaySince();
    if (since === undefined || Date.now() - since < awayMs) {
      toldBusy = false;
      return undefined;
    }
    if (!isBusy()) return "no server is connected and no session works";
    if (!toldBusy) log("no server is connected; staying until the sessions' work ends");
    toldBusy = true;
    return undefined;
  };

  const timer = setInterval(() => {
    const reason = reasonToStop();
    if (reason === undefined) return;
    clearInterval(timer);
    log(reason);
    onOrphaned();
  }, checkMs);
  return () => clearInterval(timer);
}

/** Only a folder that does not exist counts, not one that cannot be read right now. */
function isMissing(dir: string): boolean {
  try {
    statSync(dir);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
}
