import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { liveOf, type ThreadState } from "@/features/sync";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ArrowUpIcon, GitForkIcon, ImagePlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";
import { useHotkeys } from "react-hotkeys-hook";
import TextareaAutosize from "react-textarea-autosize";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { ACCEPTED_IMAGE_TYPES, checkFiles, readFiles, type Attachment } from "./attachments";
import { useAbortRun, useSendMessage } from "./queries";

type Draft = {
  readonly attachments: readonly Attachment[];
  readonly error: string | undefined;
  add(files: readonly File[]): void;
  remove(id: string): void;
  clear(): void;
};

/** The images waiting to be sent, and the last reason one was turned away. */
function useDraftAttachments(): Draft {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [error, setError] = useState<string | undefined>();
  // Files can arrive while an earlier batch is still being read; the count reserves their room.
  const count = useRef(0);
  // Bumped by `clear`, so a read that finishes after a send doesn't land in the next draft.
  const generation = useRef(0);

  const add = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    const checked = checkFiles(files, count.current);
    count.current += checked.accepted.length;
    const started = generation.current;
    void readFiles(checked.accepted).then(({ added, errors }) => {
      if (generation.current !== started) return;
      count.current -= checked.accepted.length - added.length;
      setAttachments((current) => [...current, ...added]);
      const all = [...checked.errors, ...errors];
      setError(all.length === 0 ? undefined : all.join(" "));
    });
  }, []);
  const remove = useCallback((id: string) => {
    count.current = Math.max(0, count.current - 1);
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
    setError(undefined);
  }, []);
  const clear = useCallback(() => {
    generation.current += 1;
    count.current = 0;
    setAttachments([]);
    setError(undefined);
  }, []);

  return { attachments, error, add, remove, clear };
}

/**
 * The chat body (FR-34): `children` (the transcript) plus the composer. Images come from a drop
 * anywhere on it, a paste into it (dropzone handles both), or the picker. `children` is created by the caller, so a change to the draft re-renders
 * the composer only, never the transcript.
 */
export function ChatDropzone({
  threadId,
  store,
  children,
  above,
  banner,
}: {
  threadId: string;
  store: StoreApi<ThreadState>;
  children: ReactNode;
  /** Floats just above the composer (the outline button and "↓ Latest"). */
  above?: ReactNode;
  /** FR-10 "Waiting on N open branches" line; replying stays enabled. */
  banner?: string;
}) {
  const draft = useDraftAttachments();
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    // Rejected files go through `checkFiles` too, so they get the same inline reason.
    onDrop: (accepted, rejected) => draft.add([...accepted, ...rejected.map(({ file }) => file)]),
    accept: ACCEPTED_IMAGE_TYPES,
    noClick: true,
    noKeyboard: true,
  });

  return (
    <div {...getRootProps({ className: "relative flex min-w-0 flex-1 flex-col" })}>
      <input {...getInputProps({ "aria-label": "Image files" })} />
      {children}
      {isDragActive ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center bg-background/80 text-sm font-medium backdrop-blur-sm"
        >
          <span className="rounded-xl border-2 border-dashed border-primary px-6 py-4">
            Drop images to attach them
          </span>
        </div>
      ) : null}
      <Composer
        threadId={threadId}
        store={store}
        draft={draft}
        onPickImages={open}
        above={above}
        banner={banner}
      />
    </div>
  );
}

/** The draft's identity: the same draft retried keeps its requestId; any edit gets a new one. */
function draftKey(text: string, attachments: readonly Attachment[]): string {
  return [text, ...attachments.map((attachment) => attachment.id)].join("\u0000");
}

/** Esc stops the run, unless it is closing a dialog or sheet first. */
function isEscapeForOverlay(event: KeyboardEvent | globalThis.KeyboardEvent): boolean {
  return event.defaultPrevented || document.querySelector("[role='dialog']") !== null;
}

function Composer({
  threadId,
  store,
  draft,
  onPickImages,
  above,
  banner,
}: {
  threadId: string;
  store: StoreApi<ThreadState>;
  draft: Draft;
  onPickImages: () => void;
  above: ReactNode;
  banner: string | undefined;
}) {
  const [text, setText] = useState("");
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const send = useSendMessage(threadId);
  const abort = useAbortRun(threadId);
  // A boolean, so streamed tokens never re-render the composer.
  const running = useStore(store, (state) => liveOf(state.docs).run !== undefined);

  const trimmed = text.trim();
  const canSend = !send.isPending && (trimmed !== "" || draft.attachments.length > 0);

  const submit = () => {
    if (!canSend) return;
    const key = draftKey(trimmed, draft.attachments);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    send.mutate(
      {
        text: trimmed,
        images: draft.attachments.map(({ mimeType, data }) => ({ mimeType, data })),
        requestId: attempt.current.requestId,
      },
      {
        onSuccess: () => {
          setText("");
          draft.clear();
          attempt.current = null;
        },
      },
    );
  };

  const stop = () => {
    if (running && !abort.isPending) abort.mutate();
  };
  useHotkeys("esc", stop, {
    enabled: running,
    enableOnFormTags: true,
    ignoreEventWhen: isEscapeForOverlay,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  const error =
    draft.error ??
    (send.isError ? `Not sent: ${errorMessage(send.error)}` : undefined) ??
    (abort.isError ? `Couldn't stop the run: ${errorMessage(abort.error)}` : undefined);

  return (
    <form
      aria-label="Message"
      className="sticky bottom-0 z-10 border-t bg-background/95 px-[max(1rem,env(safe-area-inset-left))] pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/80"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {above}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {banner === undefined ? null : (
          <p role="status" className="flex items-start gap-1.5 px-1 text-xs text-muted-foreground">
            <GitForkIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {banner}
          </p>
        )}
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
                  className="absolute -top-1.5 -right-1.5 rounded-full shadow-sm"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => draft.remove(attachment.id)}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {error === undefined ? null : (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-2xl border bg-card px-2 py-1.5 focus-within:ring-3 focus-within:ring-ring/50">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label="Attach images"
            onClick={onPickImages}
          >
            <ImagePlusIcon />
          </Button>
          <TextareaAutosize
            aria-label="Message text"
            placeholder={running ? "Queue a follow-up…" : "Message…"}
            className="min-h-9 flex-1 resize-none bg-transparent py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
            minRows={1}
            maxRows={10}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            enterKeyHint="send"
          />
          {running ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="shrink-0"
              aria-label="Stop the run (Esc)"
              disabled={abort.isPending}
              onClick={stop}
            >
              <SquareIcon className="fill-current" />
            </Button>
          ) : null}
          <Button
            type="submit"
            size="icon"
            className={cn("shrink-0", send.isPending && "cursor-progress")}
            aria-label="Send"
            disabled={!canSend}
          >
            {send.isPending ? <Spinner /> : <ArrowUpIcon />}
          </Button>
        </div>
      </div>
    </form>
  );
}
