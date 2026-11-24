import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type {
  InstallKind,
  InstallPreview,
  InstallTarget,
} from "@pi-canopy/shared/installs/install";
import { useEffect, useRef, useState } from "react";
import { usePreviewInstall } from "./queries";
import { SourceSearch } from "./source-search";

/**
 * The Add dialog's steps (install spec §5 "Install dialog states"). Each step holds what it shows,
 * so a reply that arrives after the user moved on can be dropped by comparing steps.
 */
export type AddStep =
  | { step: "search"; error?: string }
  | { step: "previewing"; source: string }
  | { step: "preview"; preview: InstallPreview };

/**
 * search → previewing → preview. `onClose` closes the dialog (focus returns to Add).
 */
export function AddInstallFlow({
  kind,
  target,
  onClose,
}: {
  kind: InstallKind;
  target: InstallTarget;
  onClose: () => void;
}) {
  const [step, setStep] = useState<AddStep>({ step: "search" });
  // The search text outlives the search step, so Back returns to the same results.
  const [searchText, setSearchText] = useState("");
  const previewInstall = usePreviewInstall();
  const stepRef = useRef<HTMLDivElement>(null);

  // A finished step's controls unmount; move focus to the new step so the keyboard stays in the
  // dialog. Search focuses its own field.
  useEffect(() => {
    if (step.step !== "search") stepRef.current?.focus();
  }, [step.step]);

  const startPreview = (source: string) => {
    setStep({ step: "previewing", source });
    previewInstall.mutate(
      { kind, source, target },
      {
        onSuccess: (preview) =>
          setStep((current) =>
            current.step === "previewing" && current.source === source
              ? { step: "preview", preview }
              : current,
          ),
        onError: (error) =>
          setStep((current) => {
            if (current.step !== "previewing" || current.source !== source) return current;
            // A 4xx is about the source (bad form, not found): fix it in the search field.
            return { step: "search", error: errorMessage(error) };
          }),
      },
    );
  };

  return (
    <div ref={stepRef} tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none">
      {step.step === "search" ? (
        <SourceSearch
          kind={kind}
          initialText={searchText}
          error={step.error}
          onPick={(source, text) => {
            setSearchText(text);
            startPreview(source);
          }}
        />
      ) : step.step === "previewing" ? (
        <Previewing source={step.source} onCancel={() => setStep({ step: "search" })} />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-sm break-all">{step.preview.source}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setStep({ step: "search" })}>
              Back
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Previewing({ source, onCancel }: { source: string; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        <span className="min-w-0 break-all">Fetching {source}…</span>
      </p>
      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
