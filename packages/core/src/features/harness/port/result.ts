/** The outcome of a port call that can fail in a way the caller handles. Expected failures are values, not throws. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** The session id is not one this harness knows. */
export interface UnknownSession {
  readonly kind: "unknown_session";
}

export const UNKNOWN_SESSION: UnknownSession = { kind: "unknown_session" };

/** The session runs a turn, and the call needs it idle. */
export interface SessionBusy {
  readonly kind: "busy";
}

export const SESSION_BUSY: SessionBusy = { kind: "busy" };
