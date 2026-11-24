import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ACCEPTED_IMAGE_TYPES } from "@/features/chat/composer/attachments";
import { useSkillPicker } from "@/features/chat/composer/skill-picker";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { ImagePlusIcon, XIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent, type Ref } from "react";
import { useDropzone } from "react-dropzone";
import TextareaAutosize from "react-textarea-autosize";
import { useImageDraft } from "./image-draft";
import { useStartImprove } from "./queries";

/**
 * FR-I1: describe a feature for this project. Images arrive like in the chat composer (FR-34):
 * a drop anywhere on the card, a paste into it (the dropzone handles both), or the picker. Start,
 * or Cmd/Ctrl+Enter, calls `POST /projects/:id/improve` and opens the new driver. Every driver
 * starts in Discuss (FR-I2), so there is no mode toggle; the hint under the card says so. An
 * error takes the hint's place, so the textarea's description is always the line on screen.
 * `/` opens the same skill picker as the chat composer (FR-S6); its list opens under the card,
 * since this composer sits at the top of the page.
 */
export function ImproveComposer({
  projectId,
  inputRef,
}: {
  projectId: string;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const hintId = useId();
  const navigate = useNavigate();
  const start = useStartImprove(projectId);
  const requestIdFor = useRequestId();
  const draft = useImageDraft();
  const [text, setText] = useState("");
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    // Rejected files go through `checkFiles` too, so they get the same inline reason.
    onDrop: (accepted, rejected) => draft.add([...accepted, ...rejected.map(({ file }) => file)]),
    accept: ACCEPTED_IMAGE_TYPES,
    noClick: true,
    noKeyboard: true,
  });

  const canStart = text.trim().length > 0 && !start.isPending;
  const submit = () => {
    if (!canStart) return;
    const images = draft.attachments.map(({ mimeType, data }) => ({ mimeType, data }));
    const values = { text: text.trim(), images };
    start.mutate(
      { ...values, requestId: requestIdFor(values) },
      {
        onSuccess: ({ threadId }) =>
          void navigate({
            from: "/p/$projectId",
            to: "/p/$projectId/improve/t/$threadId",
            params: { threadId },
          }),
      },
    );
  };
  const picker = useSkillPicker({ projectId, text, onPick: setText });
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picker.onKeyDown(event)) return;
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    submit();
  };
  const error = draft.error ?? (start.isError ? errorMessage(start.error) : undefined);

  return (
    <form
      aria-label="Describe a change"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-2"
    >
      {draft.attachments.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2" aria-label="Attached images">
          {draft.attachments.map((attachment) => (
            <li key={attachment.id} className="relative">
              <img
                src={attachment.previewUrl}
                alt={attachment.name}
                className="size-16 rounded-lg border object-cover"
              />
              <Button
                type="button"
                variant="secondary"
                size="icon-xs"
                className="absolute -top-1.5 -right-1.5 rounded-full shadow-sm pointer-coarse:size-8"
                aria-label={`Remove ${attachment.name}`}
                onClick={() => draft.remove(attachment.id)}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div
        {...getRootProps({
          className: cn(
            "relative flex flex-col rounded-[14px] border bg-card focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/30",
            isDragActive && "border-primary ring-3 ring-primary/30",
          ),
        })}
      >
        <input {...getInputProps({ "aria-label": "Image files" })} />
        <TextareaAutosize
          ref={inputRef}
          aria-label="Change description"
          aria-describedby={hintId}
          {...picker.textboxProps}
          placeholder="Describe a feature to build…"
          className="max-h-[50vh] min-h-16 w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-3 pb-1 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          minRows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 p-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="text-muted-foreground pointer-coarse:size-10"
            aria-label="Attach images"
            onClick={open}
          >
            <ImagePlusIcon />
          </Button>
          <Button type="submit" className="ml-auto pointer-coarse:h-10" disabled={!canStart}>
            {start.isPending ? <Spinner data-icon="inline-start" /> : null}
            Start
          </Button>
        </div>
        {isDragActive ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[14px] bg-background/80 text-sm font-medium text-primary"
          >
            Drop images to attach
          </div>
        ) : null}
      </div>
      {picker.list}
      {error === undefined ? (
        <p id={hintId} className="px-1 text-xs text-pretty text-muted-foreground">
          Start opens a planning chat. Nothing is built until you approve.
        </p>
      ) : (
        <p id={hintId} role="alert" className="px-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
