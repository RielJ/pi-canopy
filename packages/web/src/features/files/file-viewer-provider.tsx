import { useIsPaneCompact, usePaneFocused } from "@/features/panes/pane";
import { cn } from "@/lib/utils";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileViewerPanel } from "./file-viewer";
import {
  FileViewerContext,
  FileViewerOpenContext,
  type FileViewerApi,
} from "./file-viewer-context";
import type { FileRef } from "./parse-file-ref";

/**
 * Hosts the file viewer of one thread (spec W10.7) and gives file links `open()`. On md+ the
 * viewer is a sticky column to the right of `children`, so it never covers the composer; below md
 * it covers the screen. CSS picks the layout, so the first render is already right. One file at a time: opening another link replaces it. Escape or the
 * close button closes it and gives focus back to the link that opened it.
 */
export function FileViewerProvider({
  threadId,
  children,
}: {
  threadId: string;
  children: ReactNode;
}) {
  const [fileRef, setFileRef] = useState<FileRef | null>(null);
  const trigger = useRef<HTMLElement | null>(null);

  const api = useMemo<FileViewerApi>(
    () => ({
      open: (args) => {
        trigger.current = args.trigger;
        setFileRef(args.fileRef);
      },
    }),
    [],
  );

  const close = useCallback(() => {
    setFileRef(null);
    const target = trigger.current;
    if (target?.isConnected === true) target.focus();
  }, []);

  // A new thread starts with the viewer closed.
  const [shownThread, setShownThread] = useState(threadId);
  if (shownThread !== threadId) {
    setShownThread(threadId);
    setFileRef(null);
  }

  const open = fileRef !== null;
  return (
    <FileViewerContext value={api}>
      <FileViewerOpenContext value={open}>
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* Below md the viewer covers the chat; hiding it keeps its scroll and takes it out of
            the tab order and the accessibility tree. */}
          <div
            className={cn("flex min-w-0 flex-1 flex-col lg:min-h-0", open && "max-md:invisible")}
          >
            {children}
          </div>
          {open && (
            <Viewer threadId={threadId} fileRef={fileRef} onOpen={setFileRef} onClose={close} />
          )}
        </div>
      </FileViewerOpenContext>
    </FileViewerContext>
  );
}

function Viewer({
  threadId,
  fileRef,
  onOpen,
  onClose,
}: {
  threadId: string;
  fileRef: FileRef;
  onOpen: (fileRef: FileRef) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const paneFocused = usePaneFocused();
  const isCompact = useIsPaneCompact();

  // Focus moves into the viewer on open and on each new file, so Escape and the keyboard land here.
  const { path } = fileRef;
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [path]);

  useEffect(() => {
    if (!paneFocused) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, paneFocused]);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="File viewer"
      className={cn(
        "fixed inset-0 z-50 bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none",
        isCompact
          ? "lg:absolute lg:z-20 lg:pt-0 lg:pb-0"
          : "md:sticky md:inset-auto md:top-[calc(var(--app-header-h)+env(safe-area-inset-top))] md:z-auto md:h-[calc(100dvh-var(--app-header-h)-env(safe-area-inset-top))] md:w-[min(640px,45vw)] md:shrink-0 md:self-start md:border-l md:border-border md:pt-0 md:pb-0",
      )}
    >
      <FileViewerPanel threadId={threadId} fileRef={fileRef} onOpen={onOpen} onClose={onClose} />
    </aside>
  );
}
