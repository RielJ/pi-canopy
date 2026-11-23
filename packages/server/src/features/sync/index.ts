/**
 * WebSocket sync on `/ws` (spec §5.5, FR-27..FR-29, AC-8, AC-9). `main.ts` lists
 * `createSyncFeature({ threads })` after the threads and runs features. The graph builder is
 * exported for `GET /graph`, which must send the same nodes and edges the patches carry.
 */
export {
  createSyncFeature,
  DEFAULT_CLOSE_GRACE_MS,
  DEFAULT_HEARTBEAT_MS,
  DEFAULT_MAX_BUFFERED_BYTES,
  DEFAULT_MAX_PAYLOAD_BYTES,
  type SyncFeature,
  type SyncFeatureOptions,
} from "./feature";
export { buildGraph, type Graph, type GraphOptions } from "./graph";
export { WS_PATH } from "./upgrade";
