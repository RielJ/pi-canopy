/**
 * Ready to build: the session wants to change files, and the user says where. It sits at the end of
 * the transcript and leaves the composer in place, so the user can also just answer in words.
 */
import type { BuildCard, BuildOption } from "@pi-canopy/shared/cards/cards";
import { PlayIcon } from "lucide-react";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { useAnswerCard } from "./answer-card";

const OPTION: Record<BuildOption, { label: string; description: string }> = {
  own_worktree: { label: "Own worktree", description: "One agent on a separate branch" },
  project_folder: { label: "Project folder", description: "One agent, edits your files directly" },
};

export function BuildChoiceCard({ card }: { card: BuildCard }) {
  const id = useId();
  const [picked, setPicked] = useState(card.recommended);
  const answer = useAnswerCard(card.id);
  const isBusy = answer.isPending || answer.isSuccess;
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
          <label
            key={option}
            className="flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 has-data-checked:border-primary has-data-checked:bg-primary/10"
          >
            <RadioGroupItem value={option} aria-describedby={`${id}-${option}`} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">{OPTION[option].label}</span>
              <span id={`${id}-${option}`} className="text-xs text-muted-foreground">
                {OPTION[option].description}
              </span>
            </span>
            {option === card.recommended ? <Badge variant="secondary">Recommended</Badge> : null}
          </label>
        ))}
      </RadioGroup>
      {card.folderUsedBy === null ? null : (
        <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
          “{card.folderUsedBy}” already changes files in the project folder.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={isBusy || picked === null}
          onClick={() => {
            if (picked !== null) answer.mutate({ kind: "build", choice: picked });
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
      {answer.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(answer.error)}
        </p>
      ) : null}
    </section>
  );
}
