/**
 * The project folder has uncommitted files, and a worktree starts from the last commit: the user
 * commits them first or starts without them (BU-8). Canopy never copies them.
 */
import type { UncommittedChoice } from "@pi-canopy/shared/cards/cards";
import type { CheckoutFile, CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import { cn } from "cn";
import { PlayIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { ChoiceRow } from "./choice-row";

const CHANGE: Record<CheckoutFile["change"], { letter: string; label: string; color: string }> = {
  added: { letter: "A", label: "Added", color: "text-emerald-600 dark:text-emerald-400" },
  modified: { letter: "M", label: "Modified", color: "text-amber-600 dark:text-amber-400" },
  deleted: { letter: "D", label: "Deleted", color: "text-red-600 dark:text-red-400" },
};

function FileLine({ file }: { file: CheckoutFile }) {
  const { letter, label, color } = CHANGE[file.change];
  const counts = [
    file.added === null || file.added === 0 ? "" : `+${file.added}`,
    file.removed === null || file.removed === 0 ? "" : `−${file.removed}`,
  ].filter((text) => text !== "");
  return (
    <li className="flex min-w-0 items-center gap-3 text-xs">
      <span aria-hidden className={cn("w-3 shrink-0 font-mono", color)}>
        {letter}
      </span>
      <span className="sr-only">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>
        {file.path}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{counts.join(" ")}</span>
    </li>
  );
}

export function UncommittedStep({
  checkout,
  isBusy,
  error,
  onBack,
  onStart,
}: {
  checkout: CheckoutView;
  isBusy: boolean;
  error: Error | null;
  onBack: () => void;
  onStart: (choice: UncommittedChoice) => void;
}) {
  const { branch, baseBranch, files, total, commitProblem, version } = checkout;
  const id = useId();
  const canCommit = commitProblem === null;
  const [wantsCommit, setWantsCommit] = useState(true);
  const isCommit = canCommit && wantsCommit;
  const [message, setMessage] = useState("wip: uncommitted changes");
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that led here is gone, and focus with it.
  useEffect(() => heading.current?.focus(), []);
  return (
    <section
      aria-labelledby={id}
      data-role="build-card"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/50 bg-card p-4"
    >
      <h3
        id={id}
        ref={heading}
        tabIndex={-1}
        className="flex items-center gap-2 text-sm font-semibold outline-none"
      >
        <PlayIcon aria-hidden className="size-4 shrink-0 text-primary" />
        You have {total} uncommitted {total === 1 ? "file" : "files"}
      </h3>
      <p className="text-sm wrap-anywhere text-muted-foreground">
        The agent works from the last commit on {branch ?? baseBranch}, so it won’t see these
        changes yet.
      </p>
      <ul aria-label="Uncommitted files" className="flex max-h-60 flex-col gap-2 overflow-y-auto">
        {files.map((file) => (
          <FileLine key={file.path} file={file} />
        ))}
        {total > files.length ? (
          <li className="text-xs text-muted-foreground">and {total - files.length} more</li>
        ) : null}
      </ul>
      <RadioGroup
        aria-labelledby={id}
        value={isCommit ? "commit" : "leave"}
        disabled={isBusy}
        onValueChange={(value) => setWantsCommit(value === "commit")}
      >
        <ChoiceRow
          value="commit"
          label="Commit them first"
          description={commitProblem ?? "The new branch starts with these changes"}
          disabled={!canCommit}
        >
          {isCommit ? (
            <div className="pr-3 pb-3 pl-10">
              <Input
                aria-label="Commit message"
                value={message}
                disabled={isBusy}
                onChange={(event) => setMessage(event.target.value)}
              />
            </div>
          ) : null}
        </ChoiceRow>
        <ChoiceRow
          value="leave"
          label="Start without them"
          description="They stay uncommitted in your project folder"
        />
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={isBusy || (isCommit && message.trim() === "")}
          onClick={() =>
            onStart(isCommit ? { kind: "commit", message, seen: version } : { kind: "leave" })
          }
        >
          {isCommit ? "Commit and start building" : "Start building"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={isBusy}
          onClick={onBack}
        >
          Back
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
