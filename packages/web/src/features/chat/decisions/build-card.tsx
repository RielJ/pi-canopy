/**
 * Ready to build: the session wants to change files, and the user says where. It sits at the end of
 * the transcript and leaves the composer in place, so the user can also just answer in words.
 *
 * A choice that cuts a worktree starts from the last commit, so with uncommitted files in the
 * project folder the card asks about those next (`uncommitted-step.tsx`).
 */
import type { BuildCard, BuildOption } from "@pi-canopy/shared/cards/cards";
import type { CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import { PlayIcon } from "lucide-react";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { useAnswerCard, useCardCheckout } from "./answer-card";
import { ChoiceRow } from "./choice-row";
import { UncommittedStep } from "./uncommitted-step";

const OPTION: Record<BuildOption, { label: string; description: string }> = {
  own_worktree: { label: "Own worktree", description: "One agent on a separate branch" },
  project_folder: { label: "Project folder", description: "One agent, edits your files directly" },
};

/** Where the new branch starts, when that is not the base branch the user expects. */
function startNote({ branch, baseBranch }: CheckoutView): string | undefined {
  if (branch === null) {
    return `Your project folder is not on a branch, so the new branch starts from ${baseBranch}.`;
  }
  return branch === baseBranch
    ? undefined
    : `The new branch starts from ${branch}, which is checked out now, and merges back into it.`;
}

export function BuildChoiceCard({ card }: { card: BuildCard }) {
  const id = useId();
  const [picked, setPicked] = useState(card.recommended);
  const [step, setStep] = useState<"choose" | "uncommitted">("choose");
  const answer = useAnswerCard(card.id);
  const checkout = useCardCheckout({
    cardId: card.id,
    enabled: card.options.includes("own_worktree"),
  });
  const [isChecking, setIsChecking] = useState(false);
  const isBusy = isChecking || answer.isPending || answer.isSuccess;
  const note =
    picked === "own_worktree" && checkout.data !== undefined ? startNote(checkout.data) : undefined;
  const error = answer.error ?? (picked === "own_worktree" ? checkout.error : null);

  async function start(choice: BuildOption) {
    answer.reset();
    if (choice === "own_worktree") {
      setIsChecking(true);
      const { data, isError } = await checkout.refetch();
      setIsChecking(false);
      if (isError || data === undefined) return;
      if (data.total > 0) {
        setStep("uncommitted");
        return;
      }
    }
    // A file saved since the check comes back as an error; the next try lists it.
    answer.mutate({ kind: "build", choice });
  }

  if (step === "uncommitted" && checkout.data !== undefined && checkout.data.total > 0) {
    return (
      <UncommittedStep
        checkout={checkout.data}
        isBusy={isBusy}
        error={answer.error}
        onBack={() => {
          answer.reset();
          setStep("choose");
        }}
        onStart={(uncommitted) =>
          answer.mutate(
            { kind: "build", choice: "own_worktree", uncommitted },
            // The files changed since they were listed: show what is there now.
            { onError: () => void checkout.refetch() },
          )
        }
      />
    );
  }
  return (
    <section
      aria-labelledby={id}
      data-role="build-card"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/50 bg-card p-4"
    >
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <PlayIcon aria-hidden className="size-4 shrink-0 text-primary" />
        Ready to build
      </h3>
      <p dir="auto" className="text-sm wrap-anywhere text-muted-foreground">
        {card.reason}
      </p>
      <RadioGroup
        aria-labelledby={id}
        value={picked ?? ""}
        disabled={isBusy}
        onValueChange={(value) =>
          setPicked(card.options.find((option) => option === value) ?? null)
        }
      >
        {card.options.map((option) => (
          <ChoiceRow
            key={option}
            value={option}
            {...OPTION[option]}
            badge={
              option === card.recommended ? <Badge variant="secondary">Recommended</Badge> : null
            }
          />
        ))}
      </RadioGroup>
      {card.folderUsedBy === null ? null : (
        <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
          “{card.folderUsedBy}” already changes files in the project folder.
        </p>
      )}
      {note === undefined ? null : (
        <p className="text-xs wrap-anywhere text-muted-foreground">{note}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={isBusy || picked === null}
          onClick={() => {
            if (picked !== null) void start(picked);
          }}
        >
          Start building
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={isBusy}
          onClick={() => answer.mutate({ kind: "reject" })}
        >
          Not now
        </Button>
        {isBusy ? <Spinner aria-label="Sending the answer" /> : null}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}
