/** Answering a question that was meant for an agent: the button first, then the input. */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/**
 * Whether what appears takes the focus: only after the user pressed "Answer it myself" or Cancel,
 * so an input that is already open when its card mounts leaves the focus alone.
 */
export function useFocusAfterToggle() {
  const [takesFocus, setTakesFocus] = useState(false);
  return { takesFocus, toggled: () => setTakesFocus(true) };
}

function useFocusOnMount<T extends HTMLElement>(takesFocus: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (takesFocus) ref.current?.focus();
  }, [takesFocus]);
  return ref;
}

export function AnswerMyselfButton({
  takesFocus,
  onClick,
}: {
  takesFocus: boolean;
  onClick: () => void;
}) {
  const ref = useFocusOnMount<HTMLButtonElement>(takesFocus);
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="xs"
      className="ml-auto shrink-0 text-muted-foreground pointer-coarse:h-11"
      onClick={onClick}
    >
      Answer it myself
    </Button>
  );
}

export function AnswerMyselfField({
  agentTitle,
  value,
  busy,
  takesFocus,
  submit,
  onChange,
  onCancel,
}: {
  /** The agent whose place the user takes. */
  agentTitle: string;
  value: string;
  busy: boolean;
  takesFocus: boolean;
  /** The send button, when this field has its own. */
  submit?: ReactNode;
  onChange: (text: string) => void;
  onCancel: () => void;
}) {
  const answerId = useId();
  const ref = useFocusOnMount<HTMLTextAreaElement>(takesFocus);
  return (
    <>
      <label htmlFor={answerId} className="text-xs text-muted-foreground wrap-anywhere">
        Your answer, in place of {agentTitle}
      </label>
      <Textarea
        id={answerId}
        ref={ref}
        value={value}
        disabled={busy}
        className="max-h-40"
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex items-center gap-2">
        {submit}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          className="h-9 pointer-coarse:h-11"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </>
  );
}
