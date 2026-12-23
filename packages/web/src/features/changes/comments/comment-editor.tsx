import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useState, type ReactNode } from "react";

/** Writes or edits one comment. ⌘↵ saves and Esc cancels. */
export function CommentEditor({
  initialText = "",
  saveLabel,
  onSave,
  onCancel,
  onTextChange,
  children,
}: {
  initialText?: string;
  saveLabel: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  onTextChange?: (text: string) => void;
  /** Between the text and the buttons: whom the comment goes to. */
  children?: ReactNode;
}) {
  const [text, setText] = useState(initialText);
  const isEmpty = text.trim() === "";
  const save = () => (isEmpty ? undefined : onSave(text.trim()));
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Textarea
        aria-label="Comment"
        placeholder="What should the agent change here?"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the user picked a line to write about.
        autoFocus
        rows={3}
        className="max-h-60"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onTextChange?.(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            // Only the editor closes, not the view around it.
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <span className="ml-auto flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="pointer-coarse:h-11"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={isEmpty}>
            {saveLabel}
          </Button>
        </span>
      </div>
    </form>
  );
}
