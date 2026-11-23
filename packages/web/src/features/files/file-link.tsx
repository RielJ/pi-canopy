import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { useFileViewer } from "./file-viewer-context";
import type { FileRef } from "./parse-file-ref";

/**
 * The inline-code chip in the accent colour (spec W10.7). On a coarse pointer a taller invisible
 * box (`after:`) makes the hit area 44px without changing the line height.
 */
const CHIP_CLASS =
  "relative inline rounded-[0.3125rem] bg-foreground/9 px-[0.35em] py-[0.1em] align-baseline font-mono text-[0.875em] text-primary [overflow-wrap:anywhere] decoration-primary/60 underline-offset-[3px] outline-none box-decoration-clone hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-11 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:content-['']";

/**
 * A file path that opens the thread's file viewer. Without a viewer (outside a thread page) it
 * renders `fallback`, so the text reads as before.
 */
export function FileLink({
  fileRef,
  children,
  className,
  fallback,
}: {
  fileRef: FileRef;
  children: ReactNode;
  className?: string;
  fallback: ReactNode;
}) {
  const viewer = useFileViewer();
  if (viewer === null) return fallback;
  return (
    <button
      type="button"
      className={cn(CHIP_CLASS, className)}
      data-file-link={fileRef.path}
      title={`Open ${fileRef.path}`}
      onClick={(event) => viewer.open({ fileRef, trigger: event.currentTarget })}
    >
      {children}
    </button>
  );
}
