/**
 * Blocking extension dialogs (`ctx.ui.select/confirm/input/editor`) on their way to the server,
 * which shows each one as a card (option1-rewrite.md "Cards"). The host enforces the hold, not pi
 * and not the server: a dialog ends with the first of
 *
 * - the server's reply to `dialog.request` (the user answered while the session waited, or the
 *   server's own hold ran out and it replied `null`),
 * - a `dialog.answer` from the server (it restarted while the dialog waited and lost the request),
 * - the hold running out, or the extension's own `signal` or `timeout`.
 *
 * A dialog that ends without an answer resolves `undefined`, which the UI context turns into the
 * extension's refusal value. The card stays open on the server; a later answer resumes the session
 * with a new prompt.
 */
import { randomUUID } from "node:crypto";
import { ErrorCodes } from "vscode-jsonrpc/node";
import { ProtocolError } from "@/features/protocol/connection";
import type { HostToServer, ParamsOut } from "@/features/protocol/messages";

/** Codes vscode-jsonrpc rejects pending requests with when the connection goes away. */
const LOST_CONNECTION: ReadonlySet<number> = new Set([
  ErrorCodes.MessageWriteError,
  ErrorCodes.MessageReadError,
  ErrorCodes.PendingResponseRejected,
  ErrorCodes.ConnectionInactive,
]);

function lostConnection(error: unknown): boolean {
  return !(error instanceof ProtocolError) || LOST_CONNECTION.has(error.code);
}

export type DialogParams = ParamsOut<typeof HostToServer, "dialog.request">;
export type DialogAsk = Omit<DialogParams, "dialogId" | "timeoutMs">;

/** How long a session waits for an answer before it parks (option1-rewrite.md "Cards"). */
export const DIALOG_HOLD_MS = { terminal: 30 * 60_000, node: 10 * 60_000 } as const;

/** Sends a dialog to the server; resolves with its answer. Undefined when no server is connected. */
export type SendDialog = (
  params: DialogParams,
  signal: AbortSignal,
) => Promise<{ answer: unknown }> | undefined;

interface Pending {
  readonly sessionKey: string;
  finish(answer: unknown): void;
}

export class HostDialogs {
  private readonly pending = new Map<string, Pending>();

  /** `onChange` runs after each dialog starts and after each one ends. */
  constructor(
    private readonly send: SendDialog,
    private readonly onChange: (sessionKey: string) => void = () => {},
  ) {}

  /** The session's dialogs waiting for an answer. */
  countFor(sessionKey: string): number {
    let count = 0;
    for (const pending of this.pending.values()) if (pending.sessionKey === sessionKey) count += 1;
    return count;
  }

  /**
   * Asks the server and waits up to `holdMs` (or the extension's shorter `timeout`). Resolves the
   * answer, or undefined when the dialog ended without one.
   */
  ask(
    ask: DialogAsk,
    { holdMs, timeout, signal }: { holdMs: number; timeout?: number; signal?: AbortSignal },
  ): Promise<unknown> {
    if (signal?.aborted) return Promise.resolve(undefined);
    const dialogId = randomUUID();
    const timeoutMs = timeout !== undefined && timeout > 0 ? Math.min(timeout, holdMs) : holdMs;
    const controller = new AbortController();
    return new Promise((resolve) => {
      let done = false;
      const finish = (answer: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(dialogId);
        // Tells the server the session stopped waiting, so its hold ends too.
        controller.abort();
        resolve(answer ?? undefined);
        this.onChange(ask.sessionKey);
      };
      const onAbort = () => finish(undefined);
      const timer = setTimeout(onAbort, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(dialogId, { sessionKey: ask.sessionKey, finish });
      this.onChange(ask.sessionKey);

      const sent = this.send({ ...ask, dialogId, timeoutMs }, controller.signal);
      if (sent === undefined) {
        // No server to show the card: refuse now rather than wait out the hold.
        finish(undefined);
        return;
      }
      sent.then(
        ({ answer }) => finish(answer),
        (error: unknown) => {
          // A lost connection leaves the dialog waiting: a restarted server answers with
          // `dialog.answer`, or the hold runs out. A server that failed the request refused it.
          if (!lostConnection(error)) finish(undefined);
        },
      );
    });
  }

  /** The server's `dialog.answer`. False when no dialog with that id still waits. */
  answer(dialogId: string, answer: unknown): boolean {
    const pending = this.pending.get(dialogId);
    if (pending === undefined) return false;
    pending.finish(answer);
    return true;
  }

  /** Ends every dialog of a closing session without an answer. */
  cancelSession(sessionKey: string): void {
    // `finish` deletes the entry being visited, which a Map iteration allows.
    for (const pending of this.pending.values()) {
      if (pending.sessionKey === sessionKey) pending.finish(undefined);
    }
  }
}
