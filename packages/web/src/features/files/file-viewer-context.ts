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
