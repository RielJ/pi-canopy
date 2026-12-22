/**
 * Tests stay offline: no test may reach a model provider or any other host, so `just test` never
 * costs money. A test that does fails with the host it tried to reach.
 *
 * Live tests (`m0-live.test.ts`, `runs-live.test.ts`) make real model calls on purpose. They run
 * only when someone sets `PI_CANOPY_LIVE=1` for a one-off run, and that variable also turns this
 * guard off.
 *
 * Wired in as a `setupFiles` entry in every vitest project (root config, and the server and shared
 * package configs). It patches `net.Socket.prototype.connect`, which `http`/`https`, `tls` and raw
 * sockets go through. In Bun, `fetch` and `WebSocket` are native and skip `net.Socket`, so there
 * the guard wraps those two as well. Loopback and Unix
 * sockets pass, so tests that start a local server keep working. Installing twice is a no-op, since
 * `isolate: false` runs setup files once per test file in a shared worker.
 */
import net from "node:net";

export const LIVE_ENV = "PI_CANOPY_LIVE";

/** The wrapper's function name, which marks the prototype as already guarded. */
const GUARD_NAME = "piCanopyOfflineGuard";

/** True for a host a test may connect to: loopback, the unspecified address, or no host (local). */
export function isLoopback(host: string | undefined): boolean {
  if (host === undefined || host === "") return true;
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare === "::1" ||
    bare === "::" ||
    bare === "0.0.0.0" ||
    bare.startsWith("127.") ||
    bare.startsWith("::ffff:127.")
  );
}

export function offlineMessage(host: string, port: unknown): string {
  return (
    `offline guard: a test tried to connect to ${host}:${String(port)}. Tests never reach the ` +
    `network, so they never make model calls. Use the scripted provider ` +
    `(lib/durable/testing/scripted-provider.ts) or a local server. A live test that must call a ` +
    `real model is gated by describe.skipIf(!LIVE) and run once with ${LIVE_ENV}=1.`
  );
}

type Target = { readonly host: string | undefined; readonly port: unknown; readonly path: boolean };

/** Host and port from `socket.connect`'s overloads: (options), (port, host?), (path). */
export function connectTarget(args: readonly unknown[]): Target {
  const [first, second] = args;
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return { host: typeof second === "string" ? second : undefined, port: first, path: false };
  }
  if (typeof first === "string") return { host: undefined, port: undefined, path: true };
  // node passes `[options, callback]` as its normalized array to the prototype method.
  const options: unknown = Array.isArray(first) ? first[0] : first;
  if (typeof options !== "object" || options === null) {
    return { host: undefined, port: undefined, path: false };
  }
  const path = Object.getOwnPropertyDescriptor(options, "path")?.value;
  const host = Object.getOwnPropertyDescriptor(options, "host")?.value;
  const port = Object.getOwnPropertyDescriptor(options, "port")?.value;
  return {
    host: typeof host === "string" ? host : undefined,
    port,
    path: typeof path === "string",
  };
}

/** Throws when a URL points at another machine. A relative URL has no host, so it passes. */
function assertLocalUrl(url: string): void {
  if (!URL.canParse(url)) return;
  const { hostname, port, protocol } = new URL(url);
  if (isLoopback(hostname)) return;
  throw new Error(
    offlineMessage(hostname, port || (protocol === "https:" || protocol === "wss:" ? 443 : 80)),
  );
}

/** Bun's native clients, which never touch `net.Socket`. */
function guardNativeClients(): void {
  const originalFetch = globalThis.fetch;
  if (originalFetch.name !== GUARD_NAME) {
    const guarded = {
      async [GUARD_NAME](input: string | URL | Request, init?: RequestInit): Promise<Response> {
        assertLocalUrl(input instanceof Request ? input.url : String(input));
        return originalFetch(input, init);
      },
    }[GUARD_NAME];
    globalThis.fetch = Object.assign(guarded, originalFetch);
  }
  if (globalThis.WebSocket.name !== GUARD_NAME) {
    globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
      construct(target, args, newTarget) {
        assertLocalUrl(String(args[0]));
        return Reflect.construct(target, args, newTarget);
      },
      get: (target, key, receiver) =>
        key === "name" ? GUARD_NAME : Reflect.get(target, key, receiver),
    });
  }
}

export function installOfflineGuard(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[LIVE_ENV] === "1") return false;
  if (process.versions.bun !== undefined) guardNativeClients();
  const proto = net.Socket.prototype;
  if (proto.connect.name === GUARD_NAME) return true;
  const original = proto.connect;
  proto.connect = {
    [GUARD_NAME](this: net.Socket, ...args: unknown[]): net.Socket {
      const target = connectTarget(args);
      if (!target.path && !isLoopback(target.host)) {
        throw new Error(offlineMessage(target.host ?? "?", target.port));
      }
      // connect's overloads cannot take `unknown[]`; Function.prototype.apply forwards them as given.
      Function.prototype.apply.call(original, this, args);
      return this;
    },
  }[GUARD_NAME];
  return true;
}

installOfflineGuard();
