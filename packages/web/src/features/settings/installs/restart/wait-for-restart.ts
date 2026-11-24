/**
 * Polls `probe` after a restart request until the server has gone down and answers again. A
 * server that answers on every probe until `upTimeoutMs` is taken as restarted already (the gap
 * fell between two probes). Rejects when the server stays down past `timeoutMs`.
 */
export async function waitForRestart({
  probe,
  intervalMs = 500,
  upTimeoutMs = 10_000,
  timeoutMs = 60_000,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
}: {
  /** True when the server answered. */
  probe: () => Promise<boolean>;
  intervalMs?: number;
  upTimeoutMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<void> {
  const start = now();
  let wentDown = false;
  for (;;) {
    await sleep(intervalMs);
    const up = await probe();
    if (!up) wentDown = true;
    else if (wentDown || now() - start >= upTimeoutMs) return;
    if (!up && now() - start >= timeoutMs) {
      throw new Error("The server has not come back. Check the terminal that runs it.");
    }
  }
}
