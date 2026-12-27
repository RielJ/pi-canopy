/**
 * The server's connection to one host process: the typed protocol plus what the manager needs
 * to place sessions (class, release, open sessions, draining).
 */
import { connect } from "node:net";
import { connectProtocol, type ProtocolConnection } from "@pi-canopy/host/protocol/connection";
import type { HostRecord } from "@pi-canopy/host/protocol/host-record";
import { HostToServer, type ResultOut, ServerToHost } from "@pi-canopy/host/protocol/messages";
import { HOST_PROTOCOL_VERSION } from "@pi-canopy/host/protocol/versions";

export type HostConnection = ProtocolConnection<typeof ServerToHost, typeof HostToServer>;
export type HostHello = ResultOut<typeof ServerToHost, "host.hello">;

export class HostProtocolMismatch extends Error {
  constructor(
    readonly hostId: string,
    readonly hostVersion: number,
  ) {
    super(
      `host ${hostId} speaks protocol ${hostVersion}; this server speaks ${HOST_PROTOCOL_VERSION}`,
    );
    this.name = "HostProtocolMismatch";
  }
}

export class HostClient {
  private readonly sessions = new Set<string>();
  private drainingFlag: boolean;

  private constructor(
    readonly record: HostRecord,
    readonly connection: HostConnection,
    readonly hello: HostHello,
  ) {
    this.drainingFlag = hello.draining;
    for (const session of hello.sessions) this.sessions.add(session.sessionKey);
  }

  /**
   * Connects to the host's socket and says hello. `bind` runs before the hello, so handlers for
   * the host's requests and notifications are in place before the host can send any.
   */
  static async connect(
    record: HostRecord,
    bind: (connection: HostConnection, record: HostRecord) => void,
  ): Promise<HostClient> {
    const socket = connect(record.socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const connection: HostConnection = connectProtocol(socket, {
      outgoing: ServerToHost,
      incoming: HostToServer,
    });
    try {
      bind(connection, record);
      if (record.protocolVersion !== HOST_PROTOCOL_VERSION) {
        throw new HostProtocolMismatch(record.hostId, record.protocolVersion);
      }
      const hello = await connection.request("host.hello", {
        protocolVersion: HOST_PROTOCOL_VERSION,
        serverPid: process.pid,
      });
      return new HostClient(record, connection, hello);
    } catch (error) {
      connection.dispose();
      throw error;
    }
  }

  get hostId(): string {
    return this.record.hostId;
  }

  get hostClass(): HostRecord["hostClass"] {
    return this.record.hostClass;
  }

  /** The release folder the host imported pi from; `undefined` for the bundled SDK. */
  get releaseDir(): string | undefined {
    return this.record.pi.releaseDir;
  }

  /** The canopy code the host runs; `undefined` for a host from before hosts recorded it. */
  get code(): string | undefined {
    return this.record.code;
  }

  get draining(): boolean {
    return this.drainingFlag;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  hasSession(sessionKey: string): boolean {
    return this.sessions.has(sessionKey);
  }

  /** Session keys open on the host, as of the hello plus the opens and closes since. */
  sessionKeys(): string[] {
    return [...this.sessions];
  }

  /** Records a session the manager placed here; call before `session.open` so capacity counts it. */
  reserve(sessionKey: string): void {
    this.sessions.add(sessionKey);
  }

  release(sessionKey: string): void {
    this.sessions.delete(sessionKey);
  }

  async drain(): Promise<void> {
    this.drainingFlag = true;
    await this.connection.request("host.drain", {});
  }

  onClose(listener: () => void): void {
    this.connection.onClose(listener);
  }

  dispose(): void {
    this.connection.dispose();
  }
}
