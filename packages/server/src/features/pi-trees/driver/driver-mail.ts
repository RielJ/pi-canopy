/**
 * Option1-rewrite slice 39f: messages from the HEAD of a pi tree to the driver thread that launched
 * it. The driver lives on the Harness, outside the tree store, so the HEAD's tool cannot reach it
 * in its own transaction. The tool writes the message here instead, in the transaction that
 * journals it, and the mailbox hands it to the driver after the commit. A message is removed only
 * once the driver has it, so a crash or a refused hand-off sends it again; the request id keeps
 * the driver from reading it twice.
 */
import { z } from "zod";
import {
  docKind,
  type DocKey,
  type TreeStore,
  type TreeTx,
} from "@/features/engine/ports/tree-store";

export const PiDriverMailSchema = z.strictObject({
  driverId: z.string().min(1),
  fromId: z.string().min(1),
  fromTitle: z.string(),
  text: z.string(),
  /** When the HEAD wrote it; mail goes out oldest first. */
  at: z.number(),
});
export type PiDriverMail = z.infer<typeof PiDriverMailSchema>;

/** Every unsent message, in one scope, keyed by the journal entry id that recorded it. */
export const PiDriverMailDocs = docKind("pi.driverMail", PiDriverMailSchema);

const MAIL_SCOPE = "driver-mail";

function mailKey(entryId: string): DocKey {
  return { scope: MAIL_SCOPE, key: entryId };
}

/** Queues `mail` in the caller's transaction; it is sent after the commit. */
export async function queueDriverMail(
  tx: TreeTx,
  entryId: string,
  mail: PiDriverMail,
): Promise<void> {
  await tx.put(PiDriverMailDocs, mailKey(entryId), mail);
}

/** `gone`: the driver was deleted; the message is dropped. */
export type SendDriverMail = (
  mail: PiDriverMail & { readonly requestId: string },
) => Promise<"delivered" | "gone">;

export interface DriverMailbox {
  /** Sends what is queued now; later queued mail is sent on `poke`. */
  start(): void;
  /** Something may have been queued. */
  poke(): void;
  stop(): void;
  /** Resolves once the current pass is done (tests). */
  idle(): Promise<void>;
}

export function createDriverMailbox({
  store,
  send,
  onError,
  retryMs = 5_000,
}: {
  store: Pick<TreeStore, "list" | "transact">;
  send: SendDriverMail;
  onError: (error: unknown, entryId: string) => void;
  /** After a failed hand-off, the next pass starts this much later. */
  retryMs?: number;
}): DriverMailbox {
  let running: Promise<void> = Promise.resolve();
  let again = false;
  let busy = false;
  let stopped = true;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function pass(): Promise<boolean> {
    let failed = false;
    const queued = await store.list(PiDriverMailDocs, MAIL_SCOPE);
    for (const { key, value } of queued.toSorted((a, b) => a.value.at - b.value.at)) {
      if (stopped) return failed;
      try {
        await send({ ...value, requestId: `pi-head-mail:${key}` });
        await store.transact((tx) => tx.remove(PiDriverMailDocs, mailKey(key)));
      } catch (error) {
        failed = true;
        onError(error, key);
      }
    }
    return failed;
  }

  function poke(): void {
    if (stopped) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    running = (async () => {
      let failed = false;
      do {
        again = false;
        failed = await pass();
      } while (again && !stopped);
      busy = false;
      if (failed && !stopped && retry === undefined) {
        retry = setTimeout(() => {
          retry = undefined;
          poke();
        }, retryMs);
        retry.unref?.();
      }
    })();
  }

  return {
    start() {
      stopped = false;
      poke();
    },
    poke,
    stop() {
      stopped = true;
      if (retry !== undefined) clearTimeout(retry);
      retry = undefined;
    },
    idle: () => running,
  };
}
