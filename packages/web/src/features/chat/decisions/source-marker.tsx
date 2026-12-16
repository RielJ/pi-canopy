/**
 * The one-line markers under the transcript's last row (option1-rewrite.md, "Decision mode"): one
 * receipt per item the user resolved here, then one marker per item the agent waits on, which
 * opens the stepper on that item, so the newest wait sits nearest the composer. They take the place of the cards that used to be pinned there.
 */
import { CheckIcon, MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";
import type { DecisionItem, Receipt } from "./decision-items";
import { markerParts } from "./decision-items";

function isQuestion(item: DecisionItem): boolean {
  if (item.kind === "ask") return true;
  if (item.kind === "approval") return false;
  return item.card.prompt.kind !== "approval";
}

function Quote({ text }: { text: string | undefined }) {
  return text === undefined ? null : (
    <>
      {" "}
      <code className="inline-code">{text}</code>
    </>
  );
}

export function SourceMarkers({
  items,
  receipts,
  onOpen,
}: {
  items: readonly DecisionItem[];
  receipts: readonly Receipt[];
  onOpen: (key: string) => void;
}) {
  return (
    <ul aria-label="Waiting on you" className="flex min-w-0 flex-col gap-1 text-xs">
      {receipts.map((receipt) => (
        <li
          key={receipt.key}
          data-decision-receipt={receipt.key}
          className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground"
        >
          <CheckIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {receipt.text}
            <Quote text={receipt.quote} />
            <span className="tabular-nums"> · {receipt.at}</span>
          </span>
        </li>
      ))}
      {items.map((item) => {
        const { text, quote } = markerParts(item);
        const Icon = isQuestion(item) ? MessageCircleQuestionIcon : ShieldAlertIcon;
        return (
          <li key={item.key} data-decision-marker={item.key}>
            <button
              type="button"
              className="flex min-w-0 items-center gap-2 rounded-md py-1 text-left text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onOpen(item.key)}
            >
              <Icon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {text}
                <Quote text={quote} />
                <span className="text-primary">
                  {" "}
                  · {isQuestion(item) ? "answer below" : "below"}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
