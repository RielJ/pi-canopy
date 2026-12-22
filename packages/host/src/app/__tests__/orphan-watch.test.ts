import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORPHAN_CHECK_MS, SERVER_AWAY_MS, watchForOrphan } from "../orphan-watch";

let dataDir: string;
let awaySince: number | undefined;
let busy: boolean;
let endWatch: () => void;
const onOrphaned = vi.fn<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  onOrphaned.mockClear();
  dataDir = mkdtempSync(join(tmpdir(), "canopy-orphan-"));
  awaySince = Date.now();
  busy = false;
  endWatch = watchForOrphan({
    dataDir,
    awaySince: () => awaySince,
    isBusy: () => busy,
    onOrphaned,
    log: () => {},
  });
});
afterEach(() => {
  endWatch();
  vi.useRealTimers();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("watchForOrphan", () => {
  it("stops an idle host after 30 minutes without a server, once", () => {
    vi.advanceTimersByTime(SERVER_AWAY_MS - 1);
    expect(onOrphaned).not.toHaveBeenCalled();
    vi.advanceTimersByTime(ORPHAN_CHECK_MS * 3);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it("keeps a host with a server, and counts anew from when that server left", () => {
    awaySince = undefined;
    vi.advanceTimersByTime(SERVER_AWAY_MS * 3);
    awaySince = Date.now();
    vi.advanceTimersByTime(SERVER_AWAY_MS - 1);
    expect(onOrphaned).not.toHaveBeenCalled();
    vi.advanceTimersByTime(ORPHAN_CHECK_MS);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it("keeps a working host until its work ends", () => {
    busy = true;
    vi.advanceTimersByTime(SERVER_AWAY_MS * 10);
    expect(onOrphaned).not.toHaveBeenCalled();
    busy = false;
    vi.advanceTimersByTime(ORPHAN_CHECK_MS);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it("stops a working host with a server within a minute once the data folder is gone", () => {
    busy = true;
    awaySince = undefined;
    rmSync(dataDir, { recursive: true });
    vi.advanceTimersByTime(60_000);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });
});
