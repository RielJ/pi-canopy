/**
 * One subscription's updates, run one at a time in the order they were asked for, so a slow read
 * never lets an older view overwrite a newer one. Nothing runs before `ready` (the snapshot is
 * sent) or after `isClosed` turns true.
 */
export type Serial = (task: () => Promise<void> | void) => void;

export function createSerial(args: {
  readonly ready: Promise<void>;
  readonly isClosed: () => boolean;
  readonly onError: (error: unknown) => void;
}): Serial {
  let tail = args.ready;
  return (task) => {
    tail = tail
      .then(() => (args.isClosed() ? undefined : task()))
      .catch((error: unknown) => {
        args.onError(error);
      });
  };
}

/** Queues `task` on `serial`, once for all the calls that come before it starts. */
export function coalesced(serial: Serial, task: () => Promise<void>): () => void {
  let isQueued = false;
  return () => {
    if (isQueued) return;
    isQueued = true;
    serial(() => {
      isQueued = false;
      return task();
    });
  };
}

/** A promise and the function that resolves it. */
export function gate(): { readonly ready: Promise<void>; readonly open: () => void } {
  let open = (): void => {};
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open: () => open() };
}
