import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileViewerPanel } from "./file-viewer";
import { FileViewerContext, type FileViewerApi } from "./file-viewer-context";
import type { FileRef } from "./parse-file-ref";
import { useMediaQuery } from "./use-media-query";

/** Below this the viewer is a full-screen sheet; from it, a column beside the chat. */
const DESKTOP_QUERY = "(min-width: 48rem)";

/**
 * Hosts the file viewer of one thread (spec W10.7) and gives file links `open()`. On md+ the
 * viewer is a sticky column to the right of `children`, so it never covers the composer; below md
 * it is a full-screen sheet. One file at a time: opening another link replaces it. Escape or the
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
  const desktop = useMediaQuery(DESKTOP_QUERY);

  const api = useMemo<FileViewerApi>(
    () => ({
      open: (args) => {
        trigger.current = args.trigger;
        setFileRef(args.fileRef);
      },
    }),
    [],
  );

  const restoreFocus = useCallback(() => {
    const target = trigger.current;
    if (target?.isConnected === true) target.focus();
  }, []);

  const close = useCallback(() => {
    setFileRef(null);
    // The phone sheet restores focus itself, after its exit (`onCloseAutoFocus`).
    if (desktop) restoreFocus();
  }, [desktop, restoreFocus]);

  // A new thread starts with the viewer closed.
  const [shownThread, setShownThread] = useState(threadId);
  if (shownThread !== threadId) {
    setShownThread(threadId);
    setFileRef(null);
  }

  return (
    <FileViewerContext value={api}>
      <div className="flex min-w-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        {desktop && fileRef !== null && (
          <DesktopViewer
            threadId={threadId}
            fileRef={fileRef}
            onOpen={setFileRef}
            onClose={close}
          />
        )}
      </div>
      {!desktop && (
        <Sheet open={fileRef !== null} onOpenChange={(open) => !open && close()}>
          <SheetContent
            side="right"
            showCloseButton={false}
            aria-describedby={undefined}
            className="w-full gap-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              restoreFocus();
            }}
          >
            {fileRef !== null && (
              <FileViewerPanel
                threadId={threadId}
                fileRef={fileRef}
                onOpen={setFileRef}
                onClose={close}
                renderHeading={(text) => (
                  <SheetTitle className="truncate font-mono text-sm font-normal">{text}</SheetTitle>
                )}
              />
            )}
          </SheetContent>
        </Sheet>
      )}
    </FileViewerContext>
  );
}

function DesktopViewer({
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

  // Focus moves into the viewer on open and on each new file, so Escape and the keyboard land here.
  const { path } = fileRef;
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [path]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="File viewer"
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] w-[min(640px,45vw)] shrink-0 self-start border-l border-border bg-background outline-none"
    >
      <FileViewerPanel threadId={threadId} fileRef={fileRef} onOpen={onOpen} onClose={onClose} />
    </aside>
  );
}
