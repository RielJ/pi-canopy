import type { FeatureRootView } from "@pi-canopy/shared/api/views";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import { CircleCheckIcon, GitMergeIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResponsivePanel, usePanelState } from "@/components/ui/responsive-panel";
import { FeatureRootDetails, mergeStateLabel } from "./feature-root-details";
import { useFeatureRootActions } from "./queries";

function StateIcon({ feature }: { feature: FeatureRootView }) {
  switch (feature.mergeState) {
    case "none":
      return <GitMergeIcon data-icon="inline-start" />;
    case "conflict":
      return <TriangleAlertIcon data-icon="inline-start" className="text-destructive" />;
    case "merged":
      return <CircleCheckIcon data-icon="inline-start" />;
    default: {
      const exhaustive: never = feature.mergeState;
      return exhaustive;
    }
  }
}

/**
 * The graph toolbar's feature root control (FR-M3, FR-M4): the merge state on a button that opens
 * the feature root bar. Renders nothing for a root that is not a feature root.
 */
export function FeatureRootButton({ root }: { root: TreeSummary | undefined }) {
  if (root?.feature === undefined) return null;
  return <FeatureRootButtonFor rootId={root.id} feature={root.feature} />;
}

function FeatureRootButtonFor({ rootId, feature }: { rootId: string; feature: FeatureRootView }) {
  const panel = usePanelState();
  const actions = useFeatureRootActions(rootId);
  const label = mergeStateLabel(feature);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="lg"
        aria-label={`Feature branch: ${label}`}
        title={feature.branch}
        aria-haspopup="dialog"
        aria-expanded={panel.open}
        className="h-10 shrink-0 max-sm:w-10 max-sm:px-0"
        onClick={(event) => panel.openFrom(event.currentTarget)}
      >
        <StateIcon feature={feature} />
        <span className="max-sm:sr-only">{label}</span>
      </Button>
      <ResponsivePanel
        panel={panel}
        anchor="trigger"
        title="Feature branch"
        description="The feature branch, its driver, and merging it into base."
      >
        <FeatureRootDetails rootId={rootId} feature={feature} actions={actions} />
      </ResponsivePanel>
    </>
  );
}
