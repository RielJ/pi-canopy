/**
 * Typed, validating JSON-RPC over one socket. Both ends use it: the host with
 * `(ServerToHost, HostToServer)`, the server with the tables swapped.
 *
 * Outgoing params and incoming results are parsed with the method's schema, so a bug on either
 * side fails at the boundary. Incoming params that fail are answered with `-32602` (InvalidParams)
 * and never reach the handler. Relative imports only: the server imports this file as source.
 */
import type { Socket } from "node:net";
import {
  CancellationTokenSource,
  createMessageConnection,
  type DataCallback,
  type Disposable,
  ErrorCodes,
  type Message,
  type MessageConnection,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { z } from "zod";
import type {
  MethodTable,
  NotificationMethods,
  ParamsIn,
  ParamsOut,
  RequestMethods,
  ResultIn,
  ResultOut,
} from "./messages";

export interface ProtocolConnection<Out extends MethodTable, In extends MethodTable> {
  request<M extends RequestMethods<Out>>(
    method: M,
    params: ParamsIn<Out, M>,
    options?: { signal?: AbortSignal },
  ): Promise<ResultOut<Out, M>>;
  notify<M extends NotificationMethods<Out>>(method: M, params: ParamsIn<Out, M>): void;
  onRequest<M extends RequestMethods<In>>(
    method: M,
    handler: (
      params: ParamsOut<In, M>,
      signal: AbortSignal,
    ) => Promise<ResultIn<In, M>> | ResultIn<In, M>,
  ): void;
  onNotification<M extends NotificationMethods<In>>(
    method: M,
    handler: (params: ParamsOut<In, M>) => void,
  ): void;
  /** Fires once when the peer goes away or `dispose` is called. */
  onClose(listener: () => void): void;
  /**
   * Closes after the replies already written reach the peer (`socket.end`), so a reply to the
   * request that caused the close still arrives. Destroys the socket after `timeoutMs`.
   */
  end(timeoutMs?: number): Promise<void>;
  dispose(): void;
}

/** A remote error carrying a JSON-RPC code (`-32602` for invalid params). */
export class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

export const INVALID_PARAMS = ErrorCodes.InvalidParams;

/** Codes vscode-jsonrpc rejects pending requests with when the connection goes away. */
const LOST_CONNECTION: ReadonlySet<number> = new Set([
  ErrorCodes.MessageWriteError,
  ErrorCodes.MessageReadError,
  ErrorCodes.PendingResponseRejected,
  ErrorCodes.ConnectionInactive,
]);

/** Whether a request failed because the peer went away, not because it answered with an error. */
export function isLostConnection(error: unknown): boolean {
  return !(error instanceof ProtocolError) || LOST_CONNECTION.has(error.code);
}

export function connectProtocol<Out extends MethodTable, In extends MethodTable>(
  socket: Socket,
  tables: { outgoing: Out; incoming: In },
): ProtocolConnection<Out, In> {
  const writer = new TrackingWriter(socket);
  const reader = new TrackingReader(socket);
  const conn: MessageConnection = createMessageConnection(reader, writer);
  let closed = false;
  const closeListeners: Array<() => void> = [];
  const close = () => {
    if (closed) return;
    closed = true;
    // vscode-jsonrpc rejects pending requests only on dispose, not when the stream closes; without
    // this a request to a peer that died waits forever.
    conn.dispose();
    for (const listener of closeListeners.splice(0)) listener();
  };
  // Bun can report the close before vscode-jsonrpc has handled messages that already arrived, such
  // as the reply to the request that made the peer stop. Handle those first.
  const closeAfterMessages = () => void reader.handled().then(close);
  conn.onClose(closeAfterMessages);
  socket.once("close", closeAfterMessages);
  conn.listen();

  const untyped: UntypedConnection = {
    async request(method, params, options) {
      const spec = requestSpec(tables.outgoing, method);
      const outgoing = spec.params.parse(params);
      let raw: unknown;
      try {
        // Pass the token only when there is one: vscode-jsonrpc counts arguments, and a trailing
        // `undefined` would be sent as a second positional param.
        raw = options?.signal
          ? await conn.sendRequest(method, outgoing, cancellationFrom(options.signal))
          : await conn.sendRequest(method, outgoing);
      } catch (error) {
        throw toProtocolError(error);
      }
      return spec.result.parse(raw);
    },
    notify(method, params) {
      if (closed) return;
      void conn.sendNotification(method, specFor(tables.outgoing, method).params.parse(params));
    },
    onRequest(method, handler) {
      const spec = requestSpec(tables.incoming, method);
      conn.onRequest(method, async (raw: unknown, token) => {
        const parsed = spec.params.safeParse(raw);
        if (!parsed.success) {
          return new ResponseError(INVALID_PARAMS, `${method}: ${z.prettifyError(parsed.error)}`);
        }
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        try {
          return spec.result.parse(await handler(parsed.data, controller.signal));
        } catch (error) {
          if (error instanceof ProtocolError)
            return new ResponseError(error.code, error.message, error.data);
          return new ResponseError(
            ErrorCodes.InternalError,
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    },
    onNotification(method, handler) {
      const spec = specFor(tables.incoming, method);
      conn.onNotification(method, (raw: unknown) => {
        const parsed = spec.params.safeParse(raw);
        // A notification has no reply; a malformed one is dropped, never handled half-parsed.
        if (parsed.success) handler(parsed.data);
      });
    },
    onClose(listener) {
      if (closed) listener();
      else closeListeners.push(listener);
    },
    async end(timeoutMs = 1_000) {
      if (closed) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => untyped.dispose(), timeoutMs);
        untyped.onClose(() => {
          clearTimeout(timer);
          resolve();
        });
        // A reply vscode-jsonrpc has started may still wait on its write lock; end after it.
        void writer.flushed().then(() => socket.end());
      });
    },
    dispose() {
      conn.dispose();
      socket.destroy();
      close();
    },
  };
  // Every payload above went through the method's own schema, so it has that schema's type. TS
  // cannot follow a lookup by method name, hence this one widening at the boundary.
  return untyped as unknown as ProtocolConnection<Out, In>;
}

/** The connection with names and payloads unchecked by TypeScript; zod checks them at runtime. */
interface UntypedConnection {
  request(method: string, params: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
  notify(method: string, params: unknown): void;
  onRequest(method: string, handler: (params: unknown, signal: AbortSignal) => unknown): void;
  onNotification(method: string, handler: (params: unknown) => void): void;
  onClose(listener: () => void): void;
  end(timeoutMs?: number): Promise<void>;
  dispose(): void;
}

/** Knows when every message read so far has been handled, so `close` can wait for the last one. */
class TrackingReader extends StreamMessageReader {
  private queued = 0;

  override listen(callback: DataCallback): Disposable {
    return super.listen((message) => {
      callback(message);
      this.queued += 1;
      if (this.queued === 1) setImmediate(this.countDown);
    });
  }

  /** vscode-jsonrpc handles one message per `setImmediate`; this counts along behind it. */
  private readonly countDown = () => {
    this.queued -= 1;
    if (this.queued > 0) setImmediate(this.countDown);
  };

  /**
   * Resolves once nothing is queued for a few turns in a row. The reader decodes each message in a
   * `setImmediate` of its own before it calls back, so an empty queue alone does not mean done.
   */
  async handled(): Promise<void> {
    for (let idleTurns = 0; idleTurns < 4; idleTurns += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (this.queued > 0) idleTurns = -1;
    }
  }
}

/** Knows which writes are still in flight, so `end` can close after the last one. */
class TrackingWriter extends StreamMessageWriter {
  private readonly inFlight = new Set<Promise<void>>();

  override write(message: Message): Promise<void> {
    const written = super.write(message);
    this.inFlight.add(written);
    const forget = () => this.inFlight.delete(written);
    written.then(forget, forget);
    return written;
  }

  async flushed(): Promise<void> {
    // Let replies whose handler just settled call `write` first.
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.allSettled(this.inFlight);
  }
}

function specFor(table: MethodTable, method: string) {
  const spec = table[method];
  if (!spec) throw new Error(`unknown protocol method ${method}`);
  return spec;
}

function requestSpec(table: MethodTable, method: string) {
  const spec = specFor(table, method);
  if (spec.kind !== "request") throw new Error(`${method} is a notification, not a request`);
  return spec;
}

function toProtocolError(error: unknown): Error {
  if (error instanceof ResponseError)
    return new ProtocolError(error.code, error.message, error.data);
  return error instanceof Error ? error : new Error(String(error));
}

function cancellationFrom(signal: AbortSignal) {
  const source = new CancellationTokenSource();
  if (signal.aborted) source.cancel();
  else signal.addEventListener("abort", () => source.cancel(), { once: true });
  return source.token;
}
