/** Review the separate sessions: what each one builds, to edit or remove first (GR-1). */
import type { NewSessionPlan } from "@pi-canopy/shared/cards/separate";
import { PencilIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Labelled } from "./agent-form";
import { BuildFrame } from "./build-frame";

/** `key` is its index in the proposal, and stays the same when others are removed. */
export type DraftSession = NewSessionPlan & { readonly key: number };

export const sessionCount = (count: number): string =>
  `${count} ${count === 1 ? "session" : "sessions"}`;

function SessionForm({
  session,
  taken,
  onDone,
  onCancel,
}: {
  session: DraftSession;
  /** The titles of the others: two sessions cannot share one. */
  taken: readonly string[];
  onDone: (session: DraftSession) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(session.title);
  const [brief, setBrief] = useState(session.brief);
  const isTaken = taken.includes(title.trim());
  const isComplete = title.trim() !== "" && brief.trim() !== "" && !isTaken;
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape in any field cancels.
    <form
      aria-label={`Edit ${session.title}`}
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (isComplete) onDone({ ...session, title: title.trim(), brief: brief.trim() });
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) onCancel();
      }}
    >
      <Labelled label="Title">
        {(id) => (
          <Input
            id={id}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the user pressed Edit; the field is the target
            autoFocus
            maxLength={200}
            value={title}
            aria-invalid={isTaken}
            onChange={({ target }) => setTitle(target.value)}
          />
        )}
      </Labelled>
      {isTaken ? (
        <p role="alert" className="text-xs text-destructive">
          Another session has this title.
        </p>
      ) : null}
      <Labelled label="Task">
        {(id) => (
          <Textarea
            id={id}
            className="max-h-60"
            value={brief}
            onChange={({ target }) => setBrief(target.value)}
          />
        )}
      </Labelled>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          className="pointer-coarse:h-11"
          disabled={!isComplete}
        >
          Done
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function SessionsStep({
  draft,
  reason,
  note,
  takesFocus,
  isBusy,
  error,
  secondary,
  onChange,
  onStart,
}: {
  draft: readonly DraftSession[];
  /** Shown when this is the card's first step. */
  reason: string | undefined;
  /** Where the sessions' branches start from. */
  note: ReactNode;
  takesFocus: boolean;
  isBusy: boolean;
  error: Error | null;
  /** Back, or Not now when there is nothing to go back to. */
  secondary: { readonly label: string; readonly onClick: () => void };
  onChange: (draft: readonly DraftSession[]) => void;
  onStart: () => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const isLocked = isBusy || editing !== null;
  return (
    <BuildFrame title={`Start ${sessionCount(draft.length)}`} takesFocus={takesFocus} error={error}>
      {reason === undefined ? null : (
        <p dir="auto" className="text-sm wrap-anywhere text-muted-foreground">
          {reason}
        </p>
      )}
      <ul aria-label="Sessions to start" className="flex min-w-0 flex-col gap-2">
        {draft.map((session) => (
          <li
            key={session.key}
            className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/30 p-3 has-[form]:border-primary"
          >
            {editing === session.key ? (
              <SessionForm
                session={session}
                taken={draft.filter(({ key }) => key !== session.key).map(({ title }) => title)}
                onCancel={() => setEditing(null)}
                onDone={(edited) => {
                  setEditing(null);
                  onChange(draft.map((each) => (each.key === edited.key ? edited : each)));
                }}
              />
            ) : (
              <>
                <div className="flex min-w-0 items-start gap-1">
                  <h4 dir="auto" className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
                    {session.title}
                  </h4>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="-my-1 text-muted-foreground pointer-coarse:size-11"
                    aria-label={`Edit ${session.title}`}
                    disabled={isLocked}
                    onClick={() => setEditing(session.key)}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="-my-1 text-muted-foreground pointer-coarse:size-11"
                    aria-label={`Remove ${session.title}`}
                    disabled={isLocked || draft.length === 1}
                    onClick={() => onChange(draft.filter(({ key }) => key !== session.key))}
                  >
                    <XIcon />
                  </Button>
                </div>
                <p
                  dir="auto"
                  className="max-h-40 overflow-y-auto text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground"
                >
                  {session.brief}
                </p>
                {session.task === undefined ? null : (
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    Works on <span className="font-mono text-foreground">{session.task}</span>
                  </p>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Each one builds on its own branch, and you merge it on its own.
      </p>
      {note}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          // An open form has to be finished first, or its change would be lost.
          disabled={isLocked}
          onClick={onStart}
        >
          Start {sessionCount(draft.length)}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={isBusy}
          onClick={secondary.onClick}
        >
          {secondary.label}
        </Button>
        {isBusy ? <Spinner aria-label="Sending the answer" /> : null}
      </div>
    </BuildFrame>
  );
}
