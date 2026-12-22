/**
 * The process's one graceful shutdown: `close-with-grace` on every stop signal and fatal error,
 * except SIGUSR2. That signal asks for a restart (`restartSignalHandler`); if close-with-grace also
 * handled it, a server that no recipe relaunches would stop for good.
 */
import closeWithGrace, { type CloseWithGraceAsyncCallback } from "close-with-grace";
import type { Logger } from "pino";

const SHUTDOWN_DELAY_MS = 10_000;

export function gracefulShutdown(
  { log }: { log: Logger },
  close: CloseWithGraceAsyncCallback,
): ReturnType<typeof closeWithGrace> {
  return closeWithGrace({ delay: SHUTDOWN_DELAY_MS, logger: log, skip: ["SIGUSR2"] }, close);
}
