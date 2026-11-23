/**
 * pi-canopy's session-scoped document families (spec §5.2). Each is a Pi Durable
 * `defineDocFamily({ scope: "session", family: true })` (`pi-durable/dist/documents.d.ts:21`,
 * `SessionDocFamilyToken` at `dist/types.d.ts:98`): written with `tx.doc(token, key, seed)`
 * (`dist/types.d.ts:1000`), which creates the member from `initial(seed)` when it is absent.
 */
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared";

/** Every write is a complete base, never a delta: thread rows are small and change rarely. */
const alwaysCheckpoint = (): boolean => true;

/** `canopy.threads`, keyed by thread id (the thread's `ConversationId` as a decimal string). */
export const ThreadDocs = defineDocFamily<ThreadDoc, ThreadDoc>({
  kind: "canopy.threads",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/** `POST /roots` idempotency: keyed by the request's `requestId`, it names the root it created. */
export type RootRequestDoc = { threadId: string };

export const RootRequests = defineDocFamily<RootRequestDoc, RootRequestDoc>({
  kind: "canopy.rootRequests",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/**
 * The optional first message of `POST /roots`, keyed by thread id. M1.3 stores it and runs no
 * model; M1.6 (runs) sends it with `requestId` as the submission's request id, so a retry after a
 * crash cannot send it twice, then retires the member with `tx.retireDoc(PendingFirstMessages, key)`.
 */
export type PendingFirstMessageDoc = { requestId: string; text: string };

export const PendingFirstMessages = defineDocFamily<PendingFirstMessageDoc, PendingFirstMessageDoc>(
  {
    kind: "canopy.pendingFirstMessage",
    version: 1,
    scope: "session",
    family: true,
    initial: (seed) => seed,
    checkpointWhen: alwaysCheckpoint,
  },
);
