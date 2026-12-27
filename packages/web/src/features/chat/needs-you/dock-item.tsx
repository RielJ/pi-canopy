/** One open ask in the Needs-you dock. Its answer is a draft until the node's Send (NY-2). */
import { DENY_NOTE_MAX, type CardAnswer, type CardPrompt } from "@pi-canopy/shared/cards/cards";
import { CheckIcon, MessageCircleQuestionIcon, ShieldAlertIcon, Undo2Icon } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { OptionToggles } from "../decisions/select-answer";
import { clockTime } from "@/lib/clock-time";
import { alwaysAllows, GRANTS, ToolSummary } from "../approvals/approval-card";
import { AnswerMyselfButton, AnswerMyselfField, useFocusAfterToggle } from "../asks/answer-myself";
import { Markdown } from "../content/markdown";
import { type DockCard, type DockItem, readyAnswer } from "./drafts";

type DraftProps = {
  draft: CardAnswer | undefined;
  busy: boolean;
  /** `undefined` takes the answer back. */
  onDraft: (draft: CardAnswer | undefined) => void;
};

export function DockItemView({
  item: { card, node, askedAt },
  error,
  ...draftProps
}: DraftProps & { item: DockItem; error: string | undefined }) {
  const isApproval = card.kind === "approval";
  const Icon = isApproval ? ShieldAlertIcon : MessageCircleQuestionIcon;
  const isReady = readyAnswer(draftProps.draft) !== undefined;
  const isHandedOver = card.kind === "ask" && card.meantFor !== undefined;
  return (
    <li data-role="needs-you-item" className="flex min-w-0 flex-col gap-2 p-3">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {isHandedOver ? (
          <span className="min-w-0 wrap-anywhere">Question from {node.title}</span>
        ) : (
          <span>{isApproval ? "Approval" : "Question"}</span>
        )}
        <span className="shrink-0 tabular-nums">· {clockTime(askedAt)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {isReady ? <CheckIcon aria-hidden className="size-3.5" /> : null}
          {isReady ? "Ready" : "Not answered"}
        </span>
      </p>
      <ItemBody card={card} title={node.title} {...draftProps} />
      {error === undefined ? null : (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {`Couldn't send your answer. ${error}`}
        </p>
      )}
    </li>
  );
}

function ItemBody({ card, title, ...props }: DraftProps & { card: DockCard; title: string }) {
  switch (card.kind) {
    case "ask":
      return card.meantFor === undefined ? (
        <>
          <Markdown text={card.question} />
          <TextDraft label={`Your answer for ${title}`} {...props} />
        </>
      ) : (
        <HandedOverDraft question={card.question} meantFor={card.meantFor} {...props} />
      );
    case "approval":
      return <ApprovalDraft card={card} title={title} {...props} />;
    case "prompt":
      return <PromptDraft prompt={card.prompt} {...props} />;
    default: {
      const exhaustive: never = card;
      return exhaustive;
    }
  }
}

/**
 * A question the user got because the agent it was meant for can't answer. The input is open while
 * there is a draft, also an empty one, so it stays open when the dock hides it for a while.
 */
function HandedOverDraft({
  question,
  meantFor,
  draft,
  busy,
  onDraft,
}: DraftProps & { question: string; meantFor: string }) {
  const { takesFocus, toggled } = useFocusAfterToggle();
  const toggle = (next: CardAnswer | undefined) => {
    toggled();
    onDraft(next);
  };
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <p className="min-w-0 wrap-anywhere">Meant for {meantFor}, which can't answer now</p>
        {draft === undefined ? (
          <AnswerMyselfButton
            takesFocus={takesFocus}
            onClick={() => toggle({ kind: "text", text: "" })}
          />
        ) : null}
      </div>
      <Markdown text={question} />
      {draft === undefined ? null : (
        <AnswerMyselfField
          agentTitle={meantFor}
          value={draft.kind === "text" ? draft.text : ""}
          busy={busy}
          takesFocus={takesFocus}
          onChange={(text) => onDraft({ kind: "text", text })}
          onCancel={() => toggle(undefined)}
        />
      )}
    </>
  );
}

function PromptDraft({ prompt, draft, busy, onDraft }: DraftProps & { prompt: CardPrompt }) {
  const heading = (
    <p dir="auto" className="text-sm font-medium wrap-anywhere">
      {prompt.title}
    </p>
  );
  switch (prompt.kind) {
    case "select":
      return (
        <>
          {heading}
          <OptionToggles
            prompt={prompt}
            disabled={busy}
            choices={draft?.kind === "select" ? draft.choices : []}
            onChange={(choices) =>
              onDraft(choices.length === 0 ? undefined : { kind: "select", choices })
            }
          />
        </>
      );
    case "confirm": {
      const value = draft?.kind === "confirm" ? draft.value : undefined;
      return (
        <>
          {heading}
          {prompt.message === "" ? null : (
            <p className="text-sm wrap-anywhere whitespace-pre-wrap">{prompt.message}</p>
          )}
          <div role="group" aria-label={prompt.title} className="flex gap-2">
            {[true, false].map((choice) => (
              <Button
                key={String(choice)}
                type="button"
                size="sm"
                variant={value === choice ? "default" : "outline"}
                aria-pressed={value === choice}
                disabled={busy}
                className="h-9 pointer-coarse:h-11"
                onClick={() => onDraft({ kind: "confirm", value: choice })}
              >
                {choice ? "Yes" : "No"}
              </Button>
            ))}
          </div>
        </>
      );
    }
    case "input":
    case "editor":
      return (
        <>
          {heading}
          <TextDraft
            label={prompt.title}
            placeholder={prompt.kind === "input" ? prompt.placeholder : undefined}
            prefill={prompt.kind === "editor" ? prompt.prefill : undefined}
            draft={draft}
            busy={busy}
            onDraft={onDraft}
          />
        </>
      );
    default: {
      const exhaustive: never = prompt;
      return exhaustive;
    }
  }
}

function TextDraft({
  label,
  placeholder = "Write your answer…",
  prefill = "",
  draft,
  busy,
  onDraft,
}: DraftProps & {
  label: string;
  placeholder?: string | undefined;
  prefill?: string | undefined;
}) {
  return (
    <Textarea
      aria-label={label}
      placeholder={placeholder}
      disabled={busy}
      value={draft?.kind === "text" ? draft.text : prefill}
      className="max-h-40"
      onChange={(event) => onDraft({ kind: "text", text: event.target.value })}
    />
  );
}

function ApprovalDraft({
  card,
  title,
  draft,
  busy,
  onDraft,
}: DraftProps & { card: Extract<DockCard, { kind: "approval" }>; title: string }) {
  const headingId = useId();
  const noteId = useId();
  // The dock's answer can only save folders.
  const always = card.readFolders === undefined ? undefined : alwaysAllows(card);
  if (draft?.kind !== "approval") {
    return (
      <>
        <ToolSummary labelId={headingId} approval={card} />
        <div role="group" aria-labelledby={headingId} className="flex flex-wrap gap-2 pl-5.5">
          <Button
            type="button"
            size="sm"
            className="h-9 pointer-coarse:h-11"
            onClick={() => onDraft({ kind: "approval", approve: true })}
          >
            Approve
          </Button>
          {GRANTS.filter(({ grant }) => card.grants.includes(grant)).map(
            ({ grant, label, title: scope }) => (
              <Button
                key={grant}
                type="button"
                size="sm"
                variant="secondary"
                title={`Approve every ${card.tool} call in this tree ${scope}`}
                className="h-9 pointer-coarse:h-11"
                onClick={() => onDraft({ kind: "approval", approve: true, grant })}
              >
                {label}
              </Button>
            ),
          )}
          {always === undefined ? null : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-9 pointer-coarse:h-11"
              onClick={() => onDraft({ kind: "approval", approve: true, always: true })}
            >
              Always allow
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-9 pointer-coarse:h-11"
            onClick={() => onDraft({ kind: "approval", approve: false })}
          >
            Deny
          </Button>
        </div>
        {always === undefined ? null : (
          <p className="pl-5.5 text-xs text-muted-foreground wrap-anywhere">
            {always} Remove it in Settings.
          </p>
        )}
      </>
    );
  }
  const grant = GRANTS.find((each) => each.grant === draft.grant);
  return (
    <>
      <ToolSummary labelId={headingId} approval={card} />
      <div className="flex flex-wrap items-center gap-2 pl-5.5 text-sm">
        <span role="status" className="font-medium">
          {draft.always === true ? "Always allow" : draft.approve ? "Approve" : "Deny"}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={() => onDraft(undefined)}
        >
          <Undo2Icon data-icon="inline-start" />
          Undo
        </Button>
        {grant === undefined ? null : (
          <span className="text-xs text-muted-foreground">
            Also approves every {card.tool} call in this tree {grant.title}
          </span>
        )}
      </div>
      {draft.approve ? null : (
        <div className="flex flex-col gap-1 pl-5.5">
          <label htmlFor={noteId} className="text-xs text-muted-foreground">
            Tell {title} why (optional)
          </label>
          <Input
            id={noteId}
            value={draft.note ?? ""}
            maxLength={DENY_NOTE_MAX}
            disabled={busy}
            placeholder="What should it do instead?"
            onChange={(event) =>
              onDraft({ kind: "approval", approve: false, note: event.target.value })
            }
          />
        </div>
      )}
    </>
  );
}
