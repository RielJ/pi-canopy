import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiErrorOutputTail, errorMessage, isClientError } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import type {
  InstallKind,
  InstallPreview,
  InstallResponse,
  InstallTarget,
  PackagePreview,
} from "@pi-canopy/shared/installs/install";
import { useEffect, useRef, useState } from "react";
import { DoneStep, FailedStep, InstallingStep } from "./install-result";
import { PreviewFacts, type InstallChoices } from "./preview-facts";
import { useInstall, usePreviewInstall } from "./queries";
import { SkillPreviewStep } from "./skill-preview";
import { SourceSearch } from "./source-search";

/**
 * The Add dialog's steps (install spec §5 "Install dialog states"). Each step holds what it shows,
 * so a reply that arrives after the user moved on can be dropped by comparing steps.
 */
export type AddStep =
  | { step: "search"; error?: string }
  | { step: "previewing"; source: string }
  | { step: "preview"; preview: InstallPreview }
  | { step: "installing"; preview: InstallPreview }
  | { step: "done"; result: InstallResponse }
  | { step: "failed"; source: string; message: string; outputTail: readonly string[] };

/**
 * search → previewing → preview → installing → done | failed. Retry from failed stages the
 * source again. `onClose` closes the dialog (focus returns to Add).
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
  const install = useInstall(target);
  const requestId = useRequestId();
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
            if (isClientError(error)) return { step: "search", error: errorMessage(error) };
            return {
              step: "failed",
              source,
              message: errorMessage(error),
              outputTail: apiErrorOutputTail(error),
            };
          }),
      },
    );
  };

  const startInstall = (preview: InstallPreview, choices: InstallChoices) => {
    const body = {
      previewId: preview.previewId,
      picks: preview.kind === "skill" ? choices.picks : undefined,
      scriptsAllowed: preview.kind === "package" && choices.scriptsAllowed,
      globalConfirmed: preview.target.scope === "global",
    };
    setStep({ step: "installing", preview });
    install.mutate(
      { body, requestId: requestId(body) },
      {
        onSuccess: (result) => setStep({ step: "done", result }),
        onError: (error) =>
          setStep({
            step: "failed",
            source: preview.source,
            message: errorMessage(error),
            outputTail: apiErrorOutputTail(error),
          }),
      },
    );
  };

  const backToSearch = () => setStep({ step: "search" });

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
        <Previewing source={step.source} onCancel={backToSearch} />
      ) : step.step === "preview" ? (
        step.preview.kind === "skill" ? (
          <SkillPreviewStep
            preview={step.preview}
            onBack={backToSearch}
            onInstall={(choices) => startInstall(step.preview, choices)}
          />
        ) : (
          <PackageSummary
            preview={step.preview}
            onBack={backToSearch}
            onInstall={(choices) => startInstall(step.preview, choices)}
          />
        )
      ) : step.step === "installing" ? (
        <InstallingStep source={step.preview.source} />
      ) : step.step === "done" ? (
        <DoneStep result={step.result} onClose={onClose} />
      ) : (
        <FailedStep
          message={step.message}
          outputTail={step.outputTail}
          onRetry={() => startPreview(step.source)}
          onClose={onClose}
        />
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

/** A package's source and target until the full package preview lands (slice C). */
function PackageSummary({
  preview,
  onBack,
  onInstall,
}: {
  preview: PackagePreview;
  onBack: () => void;
  onInstall: (choices: InstallChoices) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PreviewFacts
        facts={[
          { label: "Source", value: preview.source },
          { label: "Writes", value: preview.targetPath },
        ]}
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="button" onClick={() => onInstall({ scriptsAllowed: false })}>
          Install
        </Button>
      </div>
    </div>
  );
}
