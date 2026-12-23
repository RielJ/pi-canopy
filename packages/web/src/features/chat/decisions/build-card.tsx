/**
 * Ready to build: the session wants to change files, and the user says where. It sits at the end of
 * the transcript and leaves the composer in place, so the user can also just answer in words.
 *
 * Steps: choose how to build; for a split, review its agents (`split-step.tsx`); and before a
 * worktree is cut, which starts from the last commit, say what happens to uncommitted files in the
 * project folder (`uncommitted-step.tsx`). A card that only offers a split starts on its review.
 */
import type { BuildCard, BuildOption, UncommittedChoice } from "@pi-canopy/shared/cards/cards";
import type { CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import { splitBuilds } from "@pi-canopy/shared/cards/split";
import { GitBranchIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { useAnswerCard, useCardCheckout } from "./answer-card";
import { BuildFrame } from "./build-frame";
import { ChoiceRow } from "./choice-row";
import { agentsOf, draftOf } from "./split-draft";
import { agentCount, SplitStep } from "./split-step";
import { UncommittedStep } from "./uncommitted-step";

const OPTION: Record<BuildOption, { label: string; description: string }> = {
  split: { label: "Split into agents", description: "Parts of one feature, merged together" },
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

type Step = "choose" | "split" | "uncommitted";

export function BuildChoiceCard({
  card,
  projectId,
}: {
  card: BuildCard;
  /** Whose models an agent can use. */
  projectId: string | undefined;
}) {
  const { split } = card;
  const firstStep: Step = card.options.some((option) => option !== "split") ? "choose" : "split";
  const [picked, setPicked] = useState(card.recommended);
  const [step, setStep] = useState<Step>(firstStep);
  const [hasMoved, setHasMoved] = useState(false);
  const [draft, setDraft] = useState(() => draftOf(split?.agents ?? []));
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const answer = useAnswerCard(card.id);
  const cutsWorktree = (choice: BuildOption | null): boolean =>
    choice === "own_worktree" ||
    (choice === "split" && split?.movesSession === true && splitBuilds(draft));
  const checkout = useCardCheckout({
    cardId: card.id,
    enabled: card.options.includes("own_worktree") || cutsWorktree("split"),
  });
  const [isChecking, setIsChecking] = useState(false);
  const isBusy = isChecking || answer.isPending || answer.isSuccess;
  const before: Step = picked === "split" ? "split" : "choose";
  // The files can be gone after a refetch.
  const shown = step === "uncommitted" && !((checkout.data?.total ?? 0) > 0) ? before : step;
  const choice = shown === "split" ? "split" : picked;
  const noteText =
    cutsWorktree(choice) && checkout.data !== undefined ? startNote(checkout.data) : undefined;
  const note =
    noteText === undefined ? null : (
      <p className="flex min-w-0 gap-2 text-xs text-muted-foreground">
        <GitBranchIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{noteText}</span>
      </p>
    );
  const error = answer.error ?? (cutsWorktree(choice) ? checkout.error : null);

  function goTo(next: Step) {
    answer.reset();
    setHasMoved(true);
    setStep(next);
  }

  function send(built: BuildOption, uncommitted?: UncommittedChoice) {
    answer.mutate(
      {
        kind: "build",
        choice: built,
        ...(uncommitted === undefined ? {} : { uncommitted }),
        ...(built === "split"
          ? { agents: agentsOf(draft), ...(dontAskAgain ? { dontAskAgain: true } : {}) }
          : {}),
      },
      // The files may have changed since they were listed: show what is there now.
      uncommitted === undefined ? {} : { onError: () => void checkout.refetch() },
    );
  }

  async function start(built: BuildOption) {
    answer.reset();
    if (cutsWorktree(built)) {
      setIsChecking(true);
      const { data, isError } = await checkout.refetch();
      setIsChecking(false);
      if (isError || data === undefined) return;
      if (data.total > 0) {
        setPicked(built);
        goTo("uncommitted");
        return;
      }
    }
    // A file saved since the check comes back as an error; the next try lists it.
    send(built);
  }

  if (shown === "uncommitted" && checkout.data !== undefined && picked !== null) {
    return (
      <UncommittedStep
        checkout={checkout.data}
        agents={picked === "split" ? draft.length : 1}
        isBusy={isBusy}
        error={answer.error}
        onBack={() => goTo(before)}
        onStart={(uncommitted) => send(picked, uncommitted)}
      />
    );
  }
  if (shown === "split" && split !== undefined) {
    return (
      <SplitStep
        draft={draft}
        reason={firstStep === "split" ? card.reason : undefined}
        profiles={split.profiles}
        projectId={projectId}
        note={note}
        takesFocus={hasMoved}
        dontAskAgain={dontAskAgain}
        isBusy={isBusy}
        error={error}
        secondary={
          firstStep === "split"
            ? { label: "Not now", onClick: () => answer.mutate({ kind: "reject" }) }
            : { label: "Back", onClick: () => goTo("choose") }
        }
        onChange={setDraft}
        onDontAskAgain={setDontAskAgain}
        onStart={() => void start("split")}
      />
    );
  }
  return (
    <BuildFrame title="Ready to build" takesFocus={hasMoved} error={error}>
      <p dir="auto" className="text-sm wrap-anywhere text-muted-foreground">
        {card.reason}
      </p>
      <RadioGroup
        aria-label="Where to build"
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
      {note}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={isBusy || picked === null}
          onClick={() => {
            if (picked === "split") goTo("split");
            else if (picked !== null) void start(picked);
          }}
        >
          {picked === "split" ? `Review ${agentCount(draft.length)}` : "Start building"}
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
    </BuildFrame>
  );
}
