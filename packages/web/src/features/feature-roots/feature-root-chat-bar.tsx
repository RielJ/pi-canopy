import type { FeatureRootView } from "@pi-canopy/shared/api/views";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { useThreadItem } from "@/features/chat/header/chat-top-bar";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { FeatureRootDetails } from "./feature-root-details";
import { useFeatureRootActions } from "./queries";
import { ResolveIntegration } from "./resolve-integration";

/** A node that conflicted while merging into the feature branch (FR-M2). */
export function isIntegrationConflict(status: ThreadStatus | undefined): boolean {
  return status?.kind === "needs_you" && status.cause === "merge_conflict";
}

/**
 * The chat's feature root slot, under the top bar: on a feature root's HEAD the feature root bar
 * (FR-I11, FR-M3, FR-M4); on a node of a feature root that conflicted with the feature branch,
 * **I resolved it** (FR-M2). Renders nothing elsewhere.
 */
export function FeatureRootChatBar({ threadId, rootId }: { threadId: string; rootId: string }) {
  const { data: roots } = useRoots();
  const feature = roots?.find((root) => root.id === rootId)?.feature;
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const listed = useThreadItem(threadId);
  if (feature === undefined) return null;
  if (threadId === rootId) return <FeatureRootStrip rootId={rootId} feature={feature} />;
  if (isIntegrationConflict(live?.status ?? listed?.status)) {
    return <ResolveIntegration threadId={threadId} />;
  }
  return null;
}

/** The feature root bar as a strip across the chat. */
export function FeatureRootStrip({
  rootId,
  feature,
}: {
  rootId: string;
  feature: FeatureRootView;
}) {
  const actions = useFeatureRootActions(rootId);
  return (
    <section aria-label="Feature branch" className="border-b bg-card">
      {/* The chat column's width, so the strip lines up with the top bar and the transcript. */}
      <div className="mx-auto w-full max-w-3xl px-4 py-3">
        <FeatureRootDetails feature={feature} actions={actions} />
      </div>
    </section>
  );
}
