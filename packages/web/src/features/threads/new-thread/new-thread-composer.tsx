import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ACCEPTED_IMAGE_TYPES } from "@/features/chat/composer/attachments";
import { useSkillPicker } from "@/features/chat/composer/skill-picker";
import { ModelPicker, type ModelPick } from "@/features/run-settings/model-chip";
import { useImageDraft } from "@/features/improve/image-draft";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import type { NewThreadSettings } from "@pi-canopy/shared/threads/thread-requests";
import type { ImageAttachment } from "@pi-canopy/shared/threads/image-attachment";
import { ThinkingLevelSchema } from "@/features/run-settings/thinking-level";
import { ArrowUpIcon, ImagePlusIcon, XIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { useDropzone } from "react-dropzone";
import TextareaAutosize from "react-textarea-autosize";

/** What a Send hands to the caller. `settings` is absent when the user kept every default. */
export type NewThreadSubmission = {
  readonly requestId: string;
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  readonly settings?: NewThreadSettings;
};

const MODEL_NOTE = "The new thread starts on this model. You can change it later in the chat.";

/** The settings with a pick applied; "Model default" thinking drops the field. */
function withPick(settings: NewThreadSettings, pick: ModelPick): NewThreadSettings {
  if (pick.kind === "model") return { ...settings, model: pick.model };
  const { thinkingLevel: _dropped, ...rest } = settings;
  return pick.thinkingLevel === null ? rest : { ...rest, thinkingLevel: pick.thinkingLevel };
}

/**
 * The composer that starts a thread: New chat and Improve (FR-I1). Images arrive like in the chat
 * composer (FR-34): a drop anywhere on the card, a paste into it (the dropzone handles both), or
 * the picker. Send, or Cmd/Ctrl+Enter, hands the draft to `onSubmit` with one `requestId` per
 * distinct draft, so a retry after a failure reuses it. The toolbar holds attach, the model picker,
 * the caller's `leading` chips (New chat's base branch), and Send; there is no mode chip, since
 * every new thread starts in Discuss. An error takes the hint's place, so the textarea's
 * description is always the line on screen. `/` opens the chat composer's skill picker (FR-S6);
 * its list opens under the card.
 */
export function NewThreadComposer({
  projectId,
  label,
  textboxLabel,
  placeholder,
  hint,
  pending,
  error,
  leading,
  chips,
  hidePickers = false,
  allowEmpty = false,
  requestKey,
  inputRef,
  onSubmit,
}: {
  projectId: string;
  /** The form's accessible name. */
  label: string;
  textboxLabel: string;
  placeholder: string;
  /** The line under the card while there is no error. */
  hint: ReactNode;
  pending: boolean;
  /** The last submission's error, shown in place of the hint. */
  error?: string;
  /** Chips after the model picker. */
  leading?: ReactNode;
  /** Chips above the textarea (Start's removable task chip, tracker FR-R9). */
  chips?: ReactNode;
  /** No attach button, model picker or skill picker (+ New task, tracker FR-R10). */
  hidePickers?: boolean;
  /** Send with no text (Start on a task: the task is the brief). */
  allowEmpty?: boolean;
  /** Values outside the draft that make a submission distinct (New chat's base branch). */
  requestKey?: unknown;
  inputRef?: Ref<HTMLTextAreaElement>;
  onSubmit: (submission: NewThreadSubmission) => void;
}) {
  const hintId = useId();
  const requestIdFor = useRequestId();
  const draft = useImageDraft();
  const [text, setText] = useState("");
  const [settings, setSettings] = useState<NewThreadSettings>({});
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    // Rejected files go through `checkFiles` too, so they get the same inline reason.
    onDrop: (accepted, rejected) => draft.add([...accepted, ...rejected.map(({ file }) => file)]),
    accept: ACCEPTED_IMAGE_TYPES,
    noClick: true,
    noKeyboard: true,
    // A draft with no attach button takes no images either.
    disabled: hidePickers,
  });

  const canSend = (allowEmpty || text.trim().length > 0) && !pending;
  const submit = () => {
    if (!canSend) return;
    const images = draft.attachments.map(({ mimeType, data }) => ({ mimeType, data }));
    const values = {
      text: text.trim(),
      images,
      ...(Object.keys(settings).length === 0 ? {} : { settings }),
    };
    onSubmit({ ...values, requestId: requestIdFor({ ...values, requestKey }) });
  };
  const skills = useSkillPicker({ projectId, text, onPick: setText });
  const picker = hidePickers ? { onKeyDown: () => false, textboxProps: {}, list: null } : skills;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picker.onKeyDown(event)) return;
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    submit();
  };
  const shownError = draft.error ?? error;

  return (
    <form
      aria-label={label}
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
            "@container relative flex flex-col rounded-xl border bg-card focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/30",
            isDragActive && "border-primary ring-3 ring-primary/30",
          ),
        })}
      >
        <input {...getInputProps({ "aria-label": "Image files" })} />
        {chips === undefined ? null : (
          <div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">{chips}</div>
        )}
        <TextareaAutosize
          ref={inputRef}
          aria-label={textboxLabel}
          aria-describedby={hintId}
          {...picker.textboxProps}
          placeholder={placeholder}
          className="max-h-[50vh] min-h-16 w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-3 pb-1 font-mono text-base leading-relaxed outline-none placeholder:text-muted-foreground sm:text-sm"
          minRows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="flex min-w-0 items-center gap-1 p-1.5">
          {hidePickers ? null : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                className="shrink-0 text-muted-foreground pointer-coarse:size-10"
                aria-label="Attach images"
                onClick={open}
              >
                <ImagePlusIcon />
              </Button>
              <ModelPicker
                projectId={projectId}
                model={settings.model ?? null}
                thinkingLevel={ThinkingLevelSchema.safeParse(settings.thinkingLevel).data ?? null}
                onPick={(pick) => setSettings((current) => withPick(current, pick))}
                note={MODEL_NOTE}
              />
            </>
          )}
          {leading}
          <Button
            type="submit"
            size="lg"
            className={cn(
              "ml-auto shrink-0 px-3 pointer-coarse:h-10",
              pending && "cursor-progress",
            )}
            aria-label="Send"
            disabled={!canSend}
          >
            {pending ? <Spinner /> : <ArrowUpIcon />}
            Send
          </Button>
        </div>
        {isDragActive ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-background/80 text-sm font-medium text-primary"
          >
            Drop images to attach
          </div>
        ) : null}
      </div>
      {picker.list}
      {shownError === undefined ? (
        <p id={hintId} className="px-1 text-xs text-pretty text-muted-foreground">
          {hint}
        </p>
      ) : (
        <p id={hintId} role="alert" className="px-1 text-xs text-destructive">
          {shownError}
        </p>
      )}
    </form>
  );
}
