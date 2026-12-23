import type { DetectedSetupValue } from "@pi-canopy/shared/project-setup/project-setup";

/** Where a proposed value came from, or a way back to it after an edit. */
export function DetectedHint({
  detected,
  value,
  onUse,
}: {
  detected: DetectedSetupValue | undefined;
  value: string;
  onUse: (value: string) => void;
}) {
  if (detected === undefined) return "Nothing found in this repo.";
  if (value.trim() === detected.value) {
    return (
      <>
        Found in <code className="font-mono text-xs">{detected.source}</code>.
      </>
    );
  }
  return (
    <button
      type="button"
      className="inline-flex min-h-11 items-center text-left underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-0"
      onClick={() => onUse(detected.value)}
    >
      <span className="wrap-anywhere">
        Use <code className="font-mono text-xs">{detected.value}</code> from {detected.source}
      </span>
    </button>
  );
}
