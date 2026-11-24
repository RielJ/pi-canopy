import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ACCEPTED_IMAGE_TYPES } from "@/features/chat/composer/attachments";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import { ThreadModeSchema, type ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { useNavigate } from "@tanstack/react-router";
import { ImagePlusIcon, XIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { useDropzone } from "react-dropzone";
import TextareaAutosize from "react-textarea-autosize";
import { useImageDraft } from "./image-draft";
import { useStartImprove } from "./queries";

/**
 * W13.3: describe a change to pi-canopy itself. Images arrive like in the chat composer (FR-34):
 * a drop anywhere on the card, a paste into it (the dropzone handles both), or the picker. Start,
 * or Cmd/Ctrl+Enter, calls `POST /improve` and opens the new thread.
 */
export function ImproveComposer() {
  const navigate = useNavigate();
  const start = useStartImprove();
  const requestIdFor = useRequestId();
  const draft = useImageDraft();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<ThreadMode>("build");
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
    const values = { text: text.trim(), images, mode };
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
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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
          aria-label="Change description"
          placeholder="Describe a change to pi-canopy…"
          className="max-h-[50vh] min-h-24 w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-3 pb-1 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          minRows={3}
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
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Mode"
            value={mode}
            onValueChange={(value) => {
              const parsed = ThreadModeSchema.safeParse(value);
              if (parsed.success) setMode(parsed.data);
            }}
          >
            <ToggleGroupItem value="build" className="pointer-coarse:h-10">
              Build
            </ToggleGroupItem>
            <ToggleGroupItem value="discuss" className="pointer-coarse:h-10">
              Discuss
            </ToggleGroupItem>
          </ToggleGroup>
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
      {error === undefined ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
