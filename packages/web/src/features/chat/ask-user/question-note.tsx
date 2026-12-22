import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PencilIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

/**
 * An optional note under a question. Collapsed it is an "Add a note" button, or a one-line
 * preview of the note; opened it is a textarea that grows with its text. Enter adds a line.
 */
export function QuestionNote({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <Textarea
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the user asked to add a note; the field is the target.
        autoFocus
        dir="auto"
        aria-label="Note for the agent"
        placeholder="Note for the agent (optional)"
        value={value}
        disabled={disabled}
        rows={2}
        className="max-h-48 min-h-16 resize-none"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      />
    );
  }
  const preview = value.trim();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      className="h-auto min-h-8 max-w-full justify-start gap-1.5 self-start px-2 py-1 text-muted-foreground pointer-coarse:min-h-11"
      onClick={() => setOpen(true)}
    >
      {preview === "" ? (
        <>
          <PlusIcon aria-hidden data-icon="inline-start" />
          Add a note
        </>
      ) : (
        <>
          <PencilIcon aria-hidden data-icon="inline-start" />
          <span dir="auto" className="min-w-0 truncate">
            {preview}
          </span>
        </>
      )}
    </Button>
  );
}
