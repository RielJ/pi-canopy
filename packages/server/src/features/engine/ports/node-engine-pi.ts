/**
 * {@link NodeEngine} for pi-engine nodes: each node is a pi session on a host, and a delivery is a
 * `session.prompt` / `steer` / `followUp` request carrying the outbox row's `requestId`. The host
 * keeps a marker per accepted `requestId` (`packages/host/src/features/sessions/requests.ts`), so a
 * resend after a crash is answered without a second message.
 *
 * Opening sessions belongs to the node runtime: this engine asks {@link PiNodeSessions} for an open
 * session and never decides where one runs.
 */
import type { HostConnection } from "@/features/engine/hosts/host-client";
import type { NodeDelivery, NodeEngine, NodeRunState } from "./node-engine";

export interface OpenNodeSession {
  readonly connection: HostConnection;
  readonly sessionKey: string;
}

export interface PiNodeSessions {
  /** Undefined for an unknown node. */
  state(nodeId: string): Promise<NodeRunState | undefined>;
  /** The node's open session, opening it first when it is closed. Throws for an unknown node. */
  ensureOpen(nodeId: string): Promise<OpenNodeSession>;
  /** The node's session when it is open now; never opens one. */
  openNow(nodeId: string): OpenNodeSession | undefined;
}

const METHOD = {
  prompt: "session.prompt",
  steer: "session.steer",
  followUp: "session.followUp",
} as const;

export function createPiNodeEngine(sessions: PiNodeSessions): NodeEngine {
  return {
    state: (nodeId) => sessions.state(nodeId),
    async deliver(delivery: NodeDelivery) {
      const { connection, sessionKey } = await sessions.ensureOpen(delivery.nodeId);
      await connection.request(METHOD[delivery.kind], {
        sessionKey,
        requestId: delivery.requestId,
        text: delivery.text,
        ...(delivery.kind === "prompt" && delivery.whenBusy !== undefined
          ? { whenBusy: delivery.whenBusy }
          : {}),
      });
    },
    async abort(nodeId) {
      if ((await sessions.state(nodeId)) !== "running") return;
      const open = sessions.openNow(nodeId);
      if (open === undefined) return;
      await open.connection.request("session.abort", { sessionKey: open.sessionKey });
    },
  };
}
