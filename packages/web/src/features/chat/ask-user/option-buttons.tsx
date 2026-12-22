import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AskUserQuestion as Question } from "@pi-canopy/shared/canopy-tools/ask-user";
import { PencilIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import type { Answer } from "./ask-user-answers";
import { QuestionNote } from "./question-note";

/** The toggle value of the own-answer row; no option label is a NUL character. */
const OWN = "\u0000own";

const ROW =
  "h-auto min-h-9 w-full px-3 py-2 text-left whitespace-normal select-none pointer-coarse:min-h-11 data-[state=on]:border-primary data-[state=on]:bg-primary/10";

/**
 * The stored answer is an own answer: a note with no pick. A note with picks reads as a note, since
 * the answer format cannot tell it from picks plus an own answer.
 */
function hasOwnText(answer: Answer): boolean {
  return answer.note.trim() !== "" && answer.labels.length === 0;
}

/**
 * A question's options, one toggle each, then a "Type my own answer" row that opens a textarea in
 * place. Single-select treats every row as a radio button: the own-answer row clears the pick, a
 * pick clears the own answer. Multi-select toggles the own-answer row alongside the picks. Either
 * way the own answer's text is the answer's note, and "Add a note" follows the options once one is
 * picked and the own-answer row is closed. Switching between the two keeps the text.
 * ⌘/Ctrl+Enter in the own answer calls `onSubmit`; Escape closes it while it is empty.
 */
export function OptionButtons({
  question,
  answer,
  disabled,
  onChange,
  onSubmit,
}: {
  question: Question;
  answer: Answer;
  disabled: boolean;
  onChange: (answer: Answer) => void;
  onSubmit: () => void;
}) {
  // Whether the user opened the row. Opening it with no text yet is local: an empty own answer is
  // no answer. A stored own answer shows it open too, without taking focus.
  const [opened, setOpened] = useState(false);
  const ownRow = useRef<HTMLButtonElement>(null);
  const own = opened || hasOwnText(answer);
  const { labels, note } = answer;

  function ownKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.key !== "Escape" || note.trim() !== "") return;
    event.preventDefault();
    setOpened(false);
    if (note !== "") onChange({ labels, note: "" });
    ownRow.current?.focus();
  }

  const items = question.options.map((option) => (
    <ToggleGroupItem
      key={option.label}
      value={option.label}
      variant="outline"
      className={`${ROW} flex-col items-start justify-center gap-0.5`}
    >
      <span dir="auto" className="wrap-anywhere">
        {option.label}
      </span>
      {option.description === "" ? null : (
        <span dir="auto" className="text-xs font-normal wrap-anywhere text-muted-foreground">
          {option.description}
        </span>
      )}
    </ToggleGroupItem>
  ));
  const ownItems = (
    <>
      <ToggleGroupItem
        ref={ownRow}
        value={OWN}
        variant="outline"
        className={`${ROW} justify-start gap-2`}
      >
        <PencilIcon aria-hidden className="text-muted-foreground" />
        Type my own answer
      </ToggleGroupItem>
      {own ? (
        <Textarea
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the user chose "Type my own answer"; the field is the target.
          autoFocus={opened}
          dir="auto"
          aria-label="Your own answer"
          placeholder="Your answer"
          value={note}
          disabled={disabled}
          rows={2}
          className="max-h-48 min-h-16 resize-none"
          onChange={(event) => {
            setOpened(true);
            onChange({ labels, note: event.target.value });
          }}
          onKeyDown={ownKeyDown}
        />
      ) : null}
    </>
  );
  const shared = {
    orientation: "vertical" as const,
    spacing: 1.5,
    disabled,
    "aria-label": question.question,
    className: "w-full",
  };

  return (
    <>
      {question.multiSelect ? (
        <ToggleGroup
          {...shared}
          type="multiple"
          value={own ? [...labels, OWN] : [...labels]}
          onValueChange={(values) => {
            const ownOn = values.includes(OWN);
            const picked = values.filter((value) => value !== OWN);
            setOpened(ownOn);
            // Opening the row takes the note as its text; closing it keeps the text as the note
            // while picks remain, and drops it once none do. Unchecking the last pick keeps the
            // note, which then reads as an own answer (shown open, not focused).
            const closedEmpty = own && !ownOn && picked.length === 0;
            onChange({ labels: picked, note: closedEmpty ? "" : note });
          }}
        >
          {items}
          {ownItems}
        </ToggleGroup>
      ) : (
        <ToggleGroup
          {...shared}
          type="single"
          value={own ? OWN : (labels[0] ?? "")}
          // A tap on the chosen row keeps it: single-select only replaces.
          onValueChange={(value) => {
            if (value === "") return;
            if (value === OWN) {
              setOpened(true);
              onChange({ labels: [], note });
              return;
            }
            setOpened(false);
            // A pick clears the own answer but keeps a note on the previous pick.
            onChange({ labels: [value], note: own ? "" : note });
          }}
        >
          {items}
          {ownItems}
        </ToggleGroup>
      )}
      {labels.length > 0 && !own ? (
        <QuestionNote
          value={note}
          disabled={disabled}
          onChange={(next) => onChange({ labels, note: next })}
        />
      ) : null}
    </>
  );
}
