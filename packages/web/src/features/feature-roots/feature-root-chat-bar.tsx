import type { FeatureView } from "@pi-canopy/shared/contract/grow/grow";
import type { ThreadStatus } from "@pi-canopy/shared/contract/threads/thread-fields";
import { useThreadFacts } from "@/features/chat/header/thread-facts";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { FeatureRootDetails } from "./feature-root-details";
import { useFeatureRootActions, useRootsFollowRootNode } from "./queries";
import { ResolveIntegration } from "./resolve-integration";

/** A node that conflicted while merging into the feature branch (FR-M2). */
export function isIntegrationConflict(status: ThreadStatus | undefined): boolean {
  return status?.kind === "needs_you" && status.cause === "merge_conflict";
}

/**
 * The chat's feature root slot, under the transcript's last row: on a feature root's HEAD the feature root bar
 * (FR-I11, FR-M3, FR-M4); on a node of a feature root that conflicted with the feature branch,
 * **I resolved it** (FR-M2). Renders nothing elsewhere.
 */
export function FeatureRootChatBar({ threadId, rootId }: { threadId: string; rootId: string }) {
  const { data: roots } = useRoots();
  const feature = roots?.find((root) => root.id === rootId)?.feature;
  const graph = useGraphSubscription(rootId);
  const live = useGraphNode(graph, threadId);
  useRootsFollowRootNode(graph, rootId);
  const listed = useThreadFacts(threadId);
  if (feature === undefined) return null;
  if (threadId === rootId) return <FeatureRootStrip rootId={rootId} feature={feature} />;
  if (isIntegrationConflict(live?.status ?? listed?.status)) {
    return <ResolveIntegration threadId={threadId} />;
  }
  return null;
}

/**
 * The feature root bar as one compact bordered row in the chat column, its edges on the messages'
 * and the composer's. No tinted band.
 */
export function FeatureRootStrip({ rootId, feature }: { rootId: string; feature: FeatureView }) {
  const actions = useFeatureRootActions(rootId);
  return (
    <section aria-label="Feature branch" className="rounded-xl border px-4 py-2.5">
      <FeatureRootDetails rootId={rootId} feature={feature} actions={actions} layout="row" />
    </section>
  );
}
