import { createContext, useContext } from "react";
import type { FileRef } from "./parse-file-ref";

/** What a file link needs from the viewer: open a file, and give focus back to the link on close. */
export type FileViewerApi = {
  readonly open: (args: {
    readonly fileRef: FileRef;
    readonly trigger: HTMLElement | null;
  }) => void;
};

/** Null outside a thread page: links then stay plain text. */
export const FileViewerContext = createContext<FileViewerApi | null>(null);

/** The viewer of the thread on screen, or null when none is mounted. */
export function useFileViewer(): FileViewerApi | null {
  return useContext(FileViewerContext);
}

/** True while the viewer shows a file. Separate from the API, so links don't re-render on toggle. */
export const FileViewerOpenContext = createContext(false);

/**
 * True while the file viewer shows a file beside the page. The page frees its width for the viewer
 * with it: a chat column squeezed between the viewer and the side columns reflows its rows so tall
 * that the list remounts the row the user clicked, and focus can't return to the link.
 */
export function useFileViewerOpen(): boolean {
  return useContext(FileViewerOpenContext);
}
