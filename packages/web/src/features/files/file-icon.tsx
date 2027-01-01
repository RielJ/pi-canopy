import { cn } from "@/lib/utils";
import { fileIconId, type FileIconId } from "./file-icon-lookup";
import { ICON_URLS, LIGHT_URLS } from "./icon-assets";

const SIZE = "size-3.5 shrink-0 select-none";

function Glyph({ id, className }: { id: FileIconId; className?: string | undefined }) {
  const light = LIGHT_URLS[id];
  if (light === undefined) {
    return (
      <img
        src={ICON_URLS[id]}
        alt=""
        aria-hidden
        draggable={false}
        className={cn(SIZE, className)}
      />
    );
  }
  return (
    <>
      <img
        src={light}
        alt=""
        aria-hidden
        draggable={false}
        className={cn(SIZE, "dark:hidden", className)}
      />
      <img
        src={ICON_URLS[id]}
        alt=""
        aria-hidden
        draggable={false}
        className={cn(SIZE, "hidden dark:block", className)}
      />
    </>
  );
}

/** A decorative icon for a file's name or type. Fixed size, so rows do not shift. */
export function FileTypeIcon({
  path,
  className,
}: {
  path: string;
  className?: string | undefined;
}) {
  return <Glyph id={fileIconId(path)} className={className} />;
}

export function FolderTypeIcon({
  open,
  className,
}: {
  open: boolean;
  className?: string | undefined;
}) {
  return <Glyph id={open ? "folder-open" : "folder"} className={className} />;
}
