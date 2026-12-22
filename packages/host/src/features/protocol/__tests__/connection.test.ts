import { mkdtempSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMessageConnection,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectProtocol,
  INVALID_PARAMS,
  ProtocolError,
  type ProtocolConnection,
} from "../connection";
import { HostToServer, type MethodTable, ServerToHost } from "../messages";
import { PROTOCOL_SAMPLES } from "../samples";

type HostEnd = ProtocolConnection<typeof HostToServer, typeof ServerToHost>;
type ServerEnd = ProtocolConnection<typeof ServerToHost, typeof HostToServer>;

/** Iterating a heterogeneous table: method names and payloads as plain values. */
interface LooseEnd {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
  onRequest(method: string, handler: (params: unknown) => unknown): void;
  onNotification(method: string, handler: (params: unknown) => void): void;
}
const loose = (end: HostEnd | ServerEnd): LooseEnd => end as unknown as LooseEnd;
type LooseSample = { params: unknown; result?: unknown };
const serverToHostSamples = Object.entries<LooseSample>(PROTOCOL_SAMPLES.serverToHost);
const hostToServerSamples = Object.entries<LooseSample>(PROTOCOL_SAMPLES.hostToServer);

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A listening unix socket and one connected client: the host listens, the server dials. */
async function socketPair(): Promise<{ hostSocket: Socket; serverSocket: Socket }> {
  const path = join(mkdtempSync(join(tmpdir(), "canopy-rpc-")), "h.sock");
  const server: Server = createServer();
  cleanups.push(() => server.close());
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const serverSocket = createConnection(path);
  await new Promise<void>((resolve) => serverSocket.once("connect", () => resolve()));
  return { hostSocket: await accepted, serverSocket };
}

async function connected(): Promise<{ host: HostEnd; server: ServerEnd }> {
  const { hostSocket, serverSocket } = await socketPair();
  const host = connectProtocol(hostSocket, { outgoing: HostToServer, incoming: ServerToHost });
  const server = connectProtocol(serverSocket, { outgoing: ServerToHost, incoming: HostToServer });
  cleanups.push(
    () => host.dispose(),
    () => server.dispose(),
  );
  return { host, server };
}

describe("protocol samples", () => {
  it("has one sample per method, so a new method cannot skip the round trip", () => {
    expect(Object.keys(PROTOCOL_SAMPLES.serverToHost).toSorted()).toEqual(
      Object.keys(ServerToHost).toSorted(),
    );
    expect(Object.keys(PROTOCOL_SAMPLES.hostToServer).toSorted()).toEqual(
      Object.keys(HostToServer).toSorted(),
    );
  });
});

interface Observed {
  received: unknown;
  result?: unknown;
}

/** Send every sample from `caller` to `callee`; record what the callee got and what came back. */
async function roundTrip(
  caller: HostEnd | ServerEnd,
  callee: HostEnd | ServerEnd,
  table: MethodTable,
  samples: Array<[string, LooseSample]>,
): Promise<Record<string, Observed>> {
  const received = new Map<string, Promise<unknown>>();
  for (const [method, sample] of samples) {
    const kind = table[method]?.kind;
    received.set(
      method,
      new Promise((resolve) => {
        if (kind === "request") {
          loose(callee).onRequest(method, (params) => {
            resolve(params);
            return sample.result;
          });
        } else {
          loose(callee).onNotification(method, resolve);
        }
      }),
    );
  }
  const observed: Record<string, Observed> = {};
  for (const [method, sample] of samples) {
    if (table[method]?.kind === "request") {
      const result = await loose(caller).request(method, sample.params);
      observed[method] = { received: await received.get(method), result };
    } else {
      loose(caller).notify(method, sample.params);
      observed[method] = { received: await received.get(method) };
    }
  }
  return observed;
}

/** What each sample should look like after the schemas fill defaults. */
function expected(table: MethodTable, samples: Array<[string, LooseSample]>) {
  const out: Record<string, Observed> = {};
  for (const [method, sample] of samples) {
    const spec = table[method];
    if (!spec) throw new Error(`no spec for ${method}`);
    out[method] =
      spec.kind === "request"
        ? { received: spec.params.parse(sample.params), result: spec.result.parse(sample.result) }
        : { received: spec.params.parse(sample.params) };
  }
  return out;
}

describe("connectProtocol over a unix socket", () => {
  it("round-trips every server → host method", async () => {
    const { host, server } = await connected();
    await expect(roundTrip(server, host, ServerToHost, serverToHostSamples)).resolves.toEqual(
      expected(ServerToHost, serverToHostSamples),
    );
  });

  it("round-trips every host → server method", async () => {
    const { host, server } = await connected();
    await expect(roundTrip(host, server, HostToServer, hostToServerSamples)).resolves.toEqual(
      expected(HostToServer, hostToServerSamples),
    );
  });

  it("answers invalid params with -32602 and never calls the handler", async () => {
    const { hostSocket, serverSocket } = await socketPair();
    const host = connectProtocol(hostSocket, { outgoing: HostToServer, incoming: ServerToHost });
    let called = false;
    host.onRequest("session.prompt", () => {
      called = true;
      return { ok: true as const };
    });
    const raw = createMessageConnection(
      new StreamMessageReader(serverSocket),
      new StreamMessageWriter(serverSocket),
    );
    raw.listen();
    cleanups.push(
      () => host.dispose(),
      () => raw.dispose(),
    );

    const error = await raw
      .sendRequest("session.prompt", { sessionKey: "", text: 3 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ResponseError);
    expect((error as ResponseError<unknown>).code).toBe(INVALID_PARAMS);
    expect((error as ResponseError<unknown>).message).toMatch(/session\.prompt/);
    expect(called).toBe(false);
  });

  it("refuses to send invalid params", async () => {
    const { server } = await connected();
    // @ts-expect-error -- the point: params that do not match the schema
    await expect(server.request("session.abort", { sessionKey: 1 })).rejects.toThrow(
      /expected string/,
    );
  });

  it("passes a handler's ProtocolError code through to the caller", async () => {
    const { host, server } = await connected();
    host.onRequest("session.open", () => {
      throw new ProtocolError(-32001, "locked by pid 4242", { pid: 4242 });
    });
    const sample = PROTOCOL_SAMPLES.serverToHost["session.open"];
    const error = await server.request("session.open", sample.params).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({
      code: -32001,
      message: "locked by pid 4242",
      data: { pid: 4242 },
    });
  });

  it("tells both ends when the socket closes", async () => {
    const { host, server } = await connected();
    const hostClosed = new Promise<string>((resolve) => host.onClose(() => resolve("closed")));
    server.dispose();
    await expect(hostClosed).resolves.toBe("closed");
    let serverClosed = false;
    server.onClose(() => (serverClosed = true));
    expect(serverClosed).toBe(true);
  });

  it("delivers the reply to the request that made the peer end the connection", async () => {
    const { host, server } = await connected();
    host.onRequest("host.drain", () => {
      setImmediate(() => void host.end());
      return { ok: true as const };
    });

    await expect(server.request("host.drain", {})).resolves.toEqual({ ok: true });
  });

  it("delivers a reply that arrived just before the socket closed", async () => {
    const { hostSocket, serverSocket } = await socketPair();
    const host = connectProtocol(hostSocket, { outgoing: HostToServer, incoming: ServerToHost });
    const server = connectProtocol(serverSocket, {
      outgoing: ServerToHost,
      incoming: HostToServer,
    });
    cleanups.push(
      () => host.dispose(),
      () => server.dispose(),
    );
    host.onRequest("host.drain", () => ({ ok: true as const }));
    // The close is reported before the reader has decoded the reply.
    serverSocket.on("data", () => serverSocket.destroy());

    await expect(server.request("host.drain", {})).resolves.toEqual({ ok: true });
  });

  it("rejects a pending request when the peer goes away without answering", async () => {
    const { hostSocket, serverSocket } = await socketPair();
    const server = connectProtocol(serverSocket, {
      outgoing: ServerToHost,
      incoming: HostToServer,
    });
    cleanups.push(() => server.dispose());
    hostSocket.once("data", () => hostSocket.destroy());

    const outcome = await server.request("host.drain", {}).then(
      () => "answered",
      (error: unknown) => (error instanceof Error ? "rejected" : "threw a non-error"),
    );

    expect(outcome).toBe("rejected");
  }, 5_000);
});
