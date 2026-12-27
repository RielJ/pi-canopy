import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ImageZoom } from "@/features/files/image-zoom";
import { chatPaneOf, usePaneFocused } from "@/features/panes/pane";
import type { ThreadState } from "@/features/sync/thread-store";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import {
  ArrowUpIcon,
  GitForkIcon,
  ImagePlusIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";
import { useHotkeys } from "react-hotkeys-hook";
import TextareaAutosize from "react-textarea-autosize";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { ACCEPTED_IMAGE_TYPES, checkFiles, readFiles, type Attachment } from "./attachments";
import { ComposerActionsContext, type ComposerActions } from "./composer-actions";
import type { ChatSource, SendInput } from "../chat-source";
import { useChatAbort, useChatSend } from "./queries";
import { type SlashCommands, useSkillPicker } from "./skill-picker";
import { START_MESSAGE, StartAnywayDialog } from "./start-anyway-dialog";
import { WhenBusyToggle } from "./when-busy-toggle";
import { composerPlaceholder } from "../header/thread-header";
import { useComposerHeight } from "../transcript/scroll/composer-height";
import type { WhenBusy } from "@pi-canopy/shared/threads/message-requests";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";

type Draft = {
  readonly attachments: readonly Attachment[];
  readonly error: string | undefined;
  add(files: readonly File[]): void;
  remove(id: string): void;
  /** A send starts with these attachments: files still being read are not part of it or of the next draft. */
  seal(): void;
  /** The send went out: its attachments leave, the ones added since stay. */
  clearSent(ids: readonly string[]): void;
};

/** The images waiting to be sent, and the last reason one was turned away. */
function useDraftAttachments(): Draft {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [error, setError] = useState<string | undefined>();
  // Files can arrive while an earlier batch is still being read; the count reserves their room.
  const count = useRef(0);
  // Bumped by `seal`, so a read that finishes after a send doesn't land in the next draft.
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
  const held = attachments.length;
  const seal = useCallback(() => {
    generation.current += 1;
    count.current = held;
  }, [held]);
  const clearSent = useCallback((ids: readonly string[]) => {
    count.current = Math.max(0, count.current - ids.length);
    setAttachments((current) => current.filter((attachment) => !ids.includes(attachment.id)));
    setError(undefined);
  }, []);

  return { attachments, error, add, remove, seal, clearSent };
}

/**
 * What the chat adds to the composer toolbar, around the parts the composer owns. `trailing` and
 * `menu` can read the composer's ▷ Build through `useComposerActions`.
 */
export type ComposerSlots = {
  /** After the image picker: the mode chip that opens Run settings. Default: a Discuss label. */
  readonly mode?: ReactNode;
  /** After the mode chip: the fork chip. */
  readonly leading?: ReactNode;
  /** Before Send: Build and Done. */
  readonly trailing?: ReactNode;
  /** After Send: ⋯ Thread actions. */
  readonly menu?: ReactNode;
};

/**
 * The chat body (FR-34): `children` (the transcript) plus the composer. Images come from a drop
 * anywhere on it, a paste into it (dropzone handles both), or the picker. `children` is created by the caller, so a change to the draft re-renders
 * the composer only, never the transcript.
 */
export function ChatDropzone({
  source,
  store,
  children,
  above,
  banner,
  slots,
  startable = false,
  queued = false,
  wake,
  placeholder = composerPlaceholder("discuss", "queued"),
  projectId,
  mode = "discuss",
  instead,
  commands,
}: {
  /** Where sends and Stop go: the thread. */
  source: ChatSource;
  store: StoreApi<ThreadState>;
  children: ReactNode;
  /**
   * In place of the composer, and no image drop: the closed-tree banner (the tree takes no
   * messages until Reopen), or the stepper of cards the agent waits on.
   */
  instead?: ReactNode;
  /**
   * The thread's mode. A message sent with no mode runs in it, so on a build thread the primary
   * button reads Build: the thread keeps building.
   */
  mode?: ThreadMode;
  /** FR-S6: the project whose enabled skills the `/` picker lists; no picker without one. */
  projectId?: string;
  /** The `/` list in place of the project's skills: a session's pi commands. */
  commands?: SlashCommands;
  /** W10.6: from the thread's mode and execution, e.g. `Build (queued)…`. */
  placeholder?: string;
  slots?: ComposerSlots;
  /** W5.1: a draft branch; an empty composer offers **Start** in place of Send. */
  startable?: boolean;
  /**
   * W7.2: the thread's build waits for a worktree. The toolbar hides Build and the empty Send, so
   * the queued bubble's Cancel is the only action; typing still brings Send back.
   */
  queued?: boolean;
  /**
   * The session sleeps: a send goes here and leaves the composer at once, because the chat shows
   * the message while the session wakes, and when it could not.
   */
  wake?: ((input: SendInput) => void) | undefined;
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
    noDrag: instead !== undefined,
  });

  const slotRef = useComposerHeight();

  return (
    <div {...getRootProps({ className: "relative flex min-w-0 flex-1 flex-col" })}>
      <input {...getInputProps({ "aria-label": "Image files" })} />
      {children}
      {isDragActive ? (
        <div
          aria-hidden
          // From lg up it covers this chat only: another can be beside it. The chat is as tall as its
          // transcript there, so the label sticks to the middle of what shows.
          className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center bg-background/80 text-sm font-medium backdrop-blur-sm lg:absolute lg:items-start"
        >
          <span className="rounded-xl lg:sticky lg:top-[45%] border-2 border-dashed border-primary px-6 py-4">
            Drop images to attach them
          </span>
        </div>
      ) : null}
      {instead !== undefined ? (
        <div
          ref={slotRef}
          data-composer-slot
          className="sticky bottom-0 z-10 mt-auto bg-background px-[env(safe-area-inset-left)] pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          {above}
          <div className="mx-auto w-full max-w-3xl px-4">{instead}</div>
        </div>
      ) : (
        <Composer
          source={source}
          store={store}
          draft={draft}
          onPickImages={open}
          above={above}
          banner={banner}
          slots={slots ?? {}}
          startable={startable}
          queued={queued}
          wake={wake}
          placeholder={placeholder}
          projectId={projectId}
          commands={commands}
          mode={mode}
        />
      )}
    </div>
  );
}

/** FR-22a: the composer's placeholder while a run is active. */
export const BUSY_PLACEHOLDER = "Steer, queue, or interrupt…";

/**
 * The draft's identity: the same draft retried keeps its requestId; any edit gets a new one. The
 * mode and the busy mode are part of it, so a Build or an Interrupt after a failed Send is a new
 * request, not a replay.
 */
function draftKey(
  text: string,
  attachments: readonly Attachment[],
  mode: ThreadMode | undefined,
  whenBusy: WhenBusy | undefined,
): string {
  return [mode ?? "", whenBusy ?? "", text, ...attachments.map((attachment) => attachment.id)].join(
    "\u0000",
  );
}

/**
 * Esc stops the run, unless it is closing a dialog or sheet first. One open over another chat (a
 * background run's peek) does not count.
 */
function isEscapeForOverlay(event: globalThis.KeyboardEvent, composer: Element | null): boolean {
  if (event.defaultPrevented) return true;
  return [...document.querySelectorAll("[role='dialog']")].some((dialog) => {
    const pane = chatPaneOf(dialog);
    return pane === null || pane === chatPaneOf(composer);
  });
}

function Composer({
  source,
  store,
  draft,
  onPickImages,
  above,
  banner,
  slots,
  startable,
  queued,
  wake,
  placeholder,
  projectId,
  commands,
  mode,
}: {
  source: ChatSource;
  store: StoreApi<ThreadState>;
  draft: Draft;
  mode: ThreadMode;
  placeholder: string;
  projectId: string | undefined;
  commands: SlashCommands | undefined;
  onPickImages: () => void;
  above: ReactNode;
  banner: string | undefined;
  slots: ComposerSlots;
  startable: boolean;
  queued: boolean;
  wake: ((input: SendInput) => void) | undefined;
}) {
  const paneFocused = usePaneFocused();
  const [text, setText] = useState("");
  const textbox = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  // W5.2: a send the server refused because a dependency is not Done, waiting for "Start anyway".
  const [refused, setRefused] = useState<{ input: SendInput; reason: string } | undefined>();
  const send = useChatSend(source);
  const abort = useChatAbort(source);
  // A boolean, so streamed tokens never re-render the composer.
  const running = useStore(store, (state) => state.composer?.running === true);
  // FR-22a: how a message typed during a run goes out; back to Steer after each send.
  const [whenBusy, setWhenBusy] = useState<WhenBusy>("steer");

  const trimmed = text.trim();
  const hasDraft = trimmed !== "" || draft.attachments.length > 0;
  const canSend = !send.isPending && hasDraft;
  // While a run streams, Send becomes Stop; typing a follow-up brings Send back to queue it. A
  // queued build hides the empty Send the same way.
  const showSend = !(running || queued) || hasDraft || send.isPending;
  // W5.1: an empty composer on a draft branch starts it with a fixed first message.
  const showStart = startable && !running && !queued && !hasDraft && !send.isPending;
  // FR-22a: Stop, then Interrupt / Queue / Steer, then Send.
  const showBusyModes = running && showSend;
  // A build thread keeps building: its plain send goes in build mode (the server's default).
  const sendLabel = mode === "build" ? "Build" : "Send";

  const deliver = (input: SendInput) => {
    // What the composer held when this send left. The textbox stays editable while the request
    // is on the wire, so only this much is cleared when it succeeds: the rest is the next draft.
    const typed = text;
    const sentIds = draft.attachments.map((attachment) => attachment.id);
    draft.seal();
    const clear = () => {
      setText((current) =>
        current.startsWith(typed) ? current.slice(typed.length).trimStart() : current,
      );
      draft.clearSent(sentIds);
      attempt.current = null;
      setRefused(undefined);
      setWhenBusy("steer");
    };
    if (wake !== undefined) {
      wake(input);
      send.reset();
      clear();
      return;
    }
    send.mutate(input, {
      onSuccess: clear,
      onError: (error) => {
        if (apiErrorCode(error) === "waiting_on_sibling") {
          setRefused({ input, reason: errorMessage(error) });
        }
      },
    });
  };

  const submit = (mode?: ThreadMode) => {
    if (!canSend) return;
    // Idle sends carry no `whenBusy`, as before FR-22a.
    const busy = running ? whenBusy : undefined;
    const key = draftKey(trimmed, draft.attachments, mode, busy);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    deliver({
      text: trimmed,
      images: draft.attachments.map(({ mimeType, data }) => ({ mimeType, data })),
      requestId: attempt.current.requestId,
      ...(mode === undefined ? {} : { mode }),
      ...(busy === undefined ? {} : { whenBusy: busy }),
    });
  };

  // W7.1: the typed message goes in build mode; an empty composer starts the build with `Start.`.
  const build = () => {
    if (send.isPending) return;
    if (hasDraft) {
      submit("build");
      return;
    }
    const key = draftKey(START_MESSAGE, [], "build", undefined);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    deliver({
      text: START_MESSAGE,
      images: [],
      requestId: attempt.current.requestId,
      mode: "build",
    });
  };
  const building = send.isPending && send.variables?.mode === "build";
  const actions: ComposerActions = { build, sending: send.isPending, building, queued };

  const start = () => {
    if (send.isPending) return;
    if (attempt.current?.key !== START_MESSAGE) {
      attempt.current = { key: START_MESSAGE, requestId: crypto.randomUUID() };
    }
    deliver({ text: START_MESSAGE, images: [], requestId: attempt.current.requestId });
  };

  // The refused send did nothing on the server, so the same requestId is safe to reuse.
  const startAnyway = () => {
    if (refused !== undefined) deliver({ ...refused.input, startAnyway: true });
  };
  const cancelStart = () => {
    setRefused(undefined);
    send.reset();
  };

  const stop = () => {
    if (running && !abort.isPending) abort.mutate();
  };
  useHotkeys("esc", stop, {
    enabled: running && paneFocused,
    enableOnFormTags: true,
    ignoreEventWhen: (event) => isEscapeForOverlay(event, textbox.current),
  });

  const picker = useSkillPicker({
    projectId,
    commands,
    text,
    // The picker focuses the box and places the caret after the ref itself (F57).
    onPick: setText,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picker.onKeyDown(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  const formRef = useComposerHeight();

  const error =
    draft.error ??
    (send.isError && apiErrorCode(send.error) !== "waiting_on_sibling"
      ? `Not sent: ${errorMessage(send.error)}`
      : undefined) ??
    (abort.isError ? `Couldn't stop the run: ${errorMessage(abort.error)}` : undefined);

  return (
    <form
      ref={formRef}
      aria-label="Message"
      // `mt-auto` pins the composer to the bottom of a short chat; `sticky` keeps it there in a
      // long one. The side padding sits inside the chat column (`px-4`), so the composer's edges
      // match the messages and the header rule at every width.
      className="sticky bottom-0 z-10 mt-auto bg-background px-[env(safe-area-inset-left)] pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {above}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4">
        {banner === undefined ? null : (
          <p
            role="status"
            className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
          >
            <GitForkIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {banner}
          </p>
        )}
        {draft.attachments.length === 0 ? null : (
          <ul className="flex flex-wrap gap-2" aria-label="Attached images">
            {draft.attachments.map((attachment, index) => (
              <li key={attachment.id} className="relative">
                <ImageZoom
                  src={attachment.previewUrl}
                  name={attachment.name}
                  mimeType={attachment.mimeType}
                  index={index + 1}
                  triggerClassName="block cursor-zoom-in rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <img
                    src={attachment.previewUrl}
                    alt={attachment.name}
                    className="size-16 rounded-lg border object-cover"
                  />
                </ImageZoom>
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
        {error === undefined ? null : (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {picker.list}
        <div className="@container flex flex-col rounded-xl border bg-card focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/30">
          <TextareaAutosize
            ref={textbox}
            aria-label="Message text"
            {...picker.textboxProps}
            placeholder={running ? BUSY_PLACEHOLDER : placeholder}
            className="max-h-[40vh] min-h-11 w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-3 pb-1 font-mono text-base leading-relaxed outline-none placeholder:text-muted-foreground sm:text-sm"
            minRows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            enterKeyHint="send"
          />
          <div className="flex min-w-0 items-center gap-1 p-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="text-muted-foreground pointer-coarse:size-10"
              aria-label="Attach images"
              onClick={onPickImages}
            >
              <ImagePlusIcon />
            </Button>
            {/* Without the chat's mode chip, a label. A narrow composer keeps the icon only, so
                Stop, Send and ⋯ never get pushed out. While the busy modes show, a narrow
                composer hides the chips to make room for them. */}
            <div className={cn("contents", showBusyModes && "hidden @2xl:contents")}>
              {slots.mode ?? (
                <span
                  title="Discuss mode"
                  className="flex h-9 shrink-0 items-center gap-1.5 px-1.5 text-sm font-medium text-muted-foreground"
                >
                  <SlidersHorizontalIcon aria-hidden className="size-4" />
                  <span className="sr-only @sm:not-sr-only">Discuss</span>
                </span>
              )}
              {slots.leading}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {showBusyModes ? null : (
                <ComposerActionsContext value={actions}>{slots.trailing}</ComposerActionsContext>
              )}
              {running ? (
                <Button
                  type="button"
                  variant={showSend ? "outline" : "secondary"}
                  size={showSend ? "icon-lg" : "lg"}
                  className={cn(showSend ? "pointer-coarse:size-10" : "px-3 pointer-coarse:h-10")}
                  aria-label="Stop the run (Esc)"
                  disabled={abort.isPending}
                  onClick={stop}
                >
                  <SquareIcon className="size-3.5 fill-current" />
                  {showSend ? null : "Stop"}
                </Button>
              ) : null}
              {showBusyModes ? <WhenBusyToggle value={whenBusy} onChange={setWhenBusy} /> : null}
              {showStart ? (
                <Button
                  type="button"
                  size="lg"
                  className="px-3 pointer-coarse:h-10"
                  onClick={start}
                >
                  <PlayIcon />
                  Start
                </Button>
              ) : showSend ? (
                <Button
                  type="submit"
                  size="lg"
                  className={cn("px-3 pointer-coarse:h-10", send.isPending && "cursor-progress")}
                  aria-label={sendLabel}
                  disabled={!canSend}
                >
                  {send.isPending && !building ? (
                    <Spinner />
                  ) : mode === "build" ? (
                    <PlayIcon />
                  ) : (
                    <ArrowUpIcon />
                  )}
                  <span className={cn(showBusyModes && "sr-only @xl:not-sr-only")}>
                    {sendLabel}
                  </span>
                </Button>
              ) : null}
              <ComposerActionsContext value={actions}>{slots.menu}</ComposerActionsContext>
            </div>
          </div>
        </div>
      </div>
      <StartAnywayDialog
        reason={refused?.reason}
        pending={send.isPending}
        onConfirm={startAnyway}
        onCancel={cancelStart}
        returnFocus={() => textbox.current?.focus()}
      />
    </form>
  );
}
