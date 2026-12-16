import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { FileWarningIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { HighlightToken } from "streamdown";
import { fetchFile } from "./api";
import type { FileView } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { CopyButton, copyText } from "./copy-button";
import { ImageActions } from "./image-actions";
import { ImageZoom } from "./image-zoom";
import { languageForPath } from "./file-language";
import { clampLineRange, type FileRef, type LineRange } from "./parse-file-ref";
import { useHighlighted } from "./use-highlighted";

/** The server cuts a file at this size (`truncated`). */
const TRUNCATE_KB = 512;

function kb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("en-US")} KB`;
}

/** Lines in `content`; a final newline does not start a line. */
function countLines(content: string): number {
  if (content === "") return 0;
  const parts = content.split("\n").length;
  return content.endsWith("\n") ? parts - 1 : parts;
}

function rangeLabel(lines: LineRange): string {
  return lines.start === lines.end ? `Line ${lines.start}` : `Lines ${lines.start}–${lines.end}`;
}

/** TanStack Query key of one file as a thread's agent sees it. */
export function fileQueryKey(threadId: string, path: string) {
  return ["threads", threadId, "files", path] as const;
}

/**
 * The open file (spec W10.7): header with the repo-relative path, Copy path and close, then the
 * file with line numbers, the selected lines marked and scrolled into view.
 */
export function FileViewerPanel({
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
  const query = useQuery({
    queryKey: fileQueryKey(threadId, fileRef.path),
    queryFn: ({ signal }) => fetchFile({ threadId, path: fileRef.path, signal }),
  });
  const result = query.data;
  const file = result?.kind === "file" ? result.file : null;
  const shownPath = file?.path ?? fileRef.path;
  // Until the file arrives the range is as written; then only the lines the file has.
  const lines =
    file === null
      ? fileRef.lines
      : clampLineRange(fileRef.lines, file.binary ? 0 : countLines(file.content));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-[max(0.5rem,env(safe-area-inset-right))] pl-4">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 className="truncate font-mono text-sm">{shownPath}</h2>
          {lines !== undefined && (
            <span className="shrink-0 text-xs text-muted-foreground">{rangeLabel(lines)}</span>
          )}
        </div>
        <CopyButton label="Copy path" copy={() => copyText(shownPath)} size="icon-sm" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close file"
          title="Close (Esc)"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {query.isPending ? (
          <LoadingFile />
        ) : query.isError ? (
          <Notice
            title="Couldn't load the file"
            detail={errorMessage(query.error)}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            }
          />
        ) : result === undefined ? null : result.kind === "not_found" ? (
          <Notice title="File not found" detail={result.message} />
        ) : result.kind === "invalid" ? (
          <Notice title="Can't open this path" detail={result.message} />
        ) : result.kind === "secret" ? (
          <Notice title="Hidden: this file may contain secrets." />
        ) : result.kind === "ambiguous" ? (
          <Candidates
            path={fileRef.path}
            candidates={result.candidates}
            onPick={(path) => onOpen({ path, lines: fileRef.lines })}
          />
        ) : (
          <FileBody file={result.file} lines={lines} />
        )}
      </div>
    </div>
  );
}

function LoadingFile() {
  return (
    <div role="status" aria-label="Loading file" className="flex flex-col gap-2 p-4">
      {[72, 54, 88, 40, 64, 80, 36].map((width, index) => (
        <Skeleton key={index} className="h-4" style={{ width: `${width}%` }} />
      ))}
    </div>
  );
}

function Notice({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 p-4 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <FileWarningIcon aria-hidden className="size-4 text-muted-foreground" />
        {title}
      </p>
      {detail !== undefined && <p className="text-muted-foreground">{detail}</p>}
      {action}
    </div>
  );
}

function Candidates({
  path,
  candidates,
  onPick,
}: {
  path: string;
  candidates: readonly string[];
  onPick: (path: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2 p-4 text-sm">
      <p className="text-muted-foreground">
        {candidates.length} files match <code className="font-mono text-foreground">{path}</code>.
        Pick one:
      </p>
      <ul aria-label="Matching files" className="flex flex-col">
        {candidates.map((candidate) => (
          <li key={candidate}>
            <button
              type="button"
              className="w-full rounded-md px-2 py-2.5 text-left font-mono text-small break-all text-primary outline-none hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => onPick(candidate)}
            >
              {candidate}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "PNG image", "SVG image": the subtype of `image/png`, `image/svg+xml`, `image/x-icon`. */
function imageKind(mimeType: string): string {
  const subtype = mimeType.replace(/^image\/(x-)?/, "").replace(/\+.*$/, "");
  return `${subtype.toUpperCase()} image`;
}

/**
 * An image file (the server sends its bytes when it is small enough): the image on a muted
 * backdrop, a click opens it full size, plus its type, size, Copy image and Download.
 */
function ImagePreview({ file, image }: { file: FileView; image: NonNullable<FileView["image"]> }) {
  const src = `data:${image.mimeType};base64,${image.data}`;
  return (
    <figure className="flex flex-col gap-2 border-b border-border p-4">
      <ImageZoom
        src={src}
        name={file.path}
        mimeType={image.mimeType}
        index={1}
        triggerClassName="flex min-h-32 cursor-zoom-in items-center justify-center rounded-md bg-muted p-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <img
          src={src}
          alt={file.path}
          className="max-h-[60dvh] max-w-full object-contain"
          decoding="async"
        />
      </ImageZoom>
      <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {imageKind(image.mimeType)}, {kb(file.size)}
        </span>
        <ImageActions src={src} mimeType={image.mimeType} index={1} />
      </figcaption>
    </figure>
  );
}

function FileBody({ file, lines }: { file: FileView; lines: LineRange | undefined }) {
  const stale =
    file.source === "root" ? (
      <p className="border-b border-border bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
        Showing the current version; this thread's branch no longer exists.
      </p>
    ) : null;
  const preview = file.image === undefined ? null : <ImagePreview file={file} image={file.image} />;
  if (file.binary) {
    return (
      <>
        {stale}
        {preview ?? <Notice title={`Binary file, ${kb(file.size)}`} />}
      </>
    );
  }
  // A text image (SVG) shows the picture above its source, so line links still land.
  return (
    <>
      {stale}
      {preview}
      {file.truncated && (
        <p className="border-b border-border bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
          Showing the first {TRUNCATE_KB} KB of {kb(file.size)}.
        </p>
      )}
      <CodeLines code={file.content} path={file.path} lines={lines} />
    </>
  );
}

/**
 * `lines` as exactly `count` rows, the `countLines` rule: a single final newline adds no row, and
 * every blank line after it is a row. Shiki emits one empty row past a final newline (cut here);
 * `plainResult` drops every trailing empty row, as streamdown's transcript blocks do (added back).
 */
function fitRows(lines: HighlightToken[][], count: number): HighlightToken[][] {
  if (lines.length >= count) return lines.length === count ? lines : lines.slice(0, count);
  return [...lines, ...Array.from({ length: count - lines.length }, (): HighlightToken[] => [])];
}

/** The token styles streamdown's code blocks use, so both read the same in light and dark. */
function tokenStyle(token: HighlightToken): Record<string, string> {
  const style: Record<string, string> = {};
  if (token.color !== undefined) style["--sdm-c"] = token.color;
  for (const [key, value] of Object.entries(token.htmlStyle ?? {})) {
    if (key === "color") style["--sdm-c"] = value;
    else if (key !== "background-color") style[key] = value;
  }
  return style;
}

/**
 * A file's text with line numbers, highlighted. `lines` is selected and scrolled to; `marked`
 * tints the lines a diff changed (side panel SP-19).
 */
export function CodeLines({
  code,
  path,
  lines,
  marked,
}: {
  code: string;
  path: string;
  lines: LineRange | undefined;
  marked?: ReadonlySet<number>;
}) {
  const highlighted = useHighlighted(code, languageForPath(path));
  const firstSelected = useRef<HTMLDivElement>(null);
  const start = lines?.start;
  useEffect(() => {
    firstSelected.current?.scrollIntoView({ block: "center" });
  }, [path, start]);

  // The same count the header clamps `lines` to, so every line a link can select has a row.
  const rows = fitRows(highlighted.tokens, countLines(code));
  const total = rows.length;
  const gutter = `${String(total).length + 1}ch`;
  return (
    <pre className="min-w-max py-2 font-mono text-small leading-5">
      <code>
        {rows.map((tokens, index) => {
          const number = index + 1;
          const selected = lines !== undefined && number >= lines.start && number <= lines.end;
          const changed = marked?.has(number) === true;
          return (
            <div
              key={number}
              ref={number === lines?.start ? firstSelected : undefined}
              data-testid="file-line"
              data-selected={selected ? "true" : undefined}
              data-changed={changed ? "true" : undefined}
              className={cn(
                "flex pr-4",
                changed && "bg-emerald-500/10",
                selected && "bg-primary/12",
              )}
            >
              {/* Sticky on an opaque background, so the numbers and the range marker stay put
                  while a long line scrolls sideways; the inset shadow repaints the row's tint. */}
              <span
                aria-hidden
                className={cn(
                  "sticky left-0 shrink-0 bg-background pr-4 pl-2 text-right text-muted-foreground/70 select-none",
                  changed &&
                    !selected &&
                    "text-emerald-700 shadow-[inset_2px_0_0_var(--color-emerald-500)] dark:text-emerald-400",
                  selected &&
                    "text-primary shadow-[inset_2px_0_0_var(--color-primary),inset_0_0_0_100vmax_color-mix(in_oklab,var(--color-primary)_12%,transparent)]",
                )}
                style={{ width: gutter, boxSizing: "content-box" }}
              >
                {number}
              </span>
              <span className="whitespace-pre">
                {tokens.map((token, tokenIndex) => (
                  <span
                    key={tokenIndex}
                    className="text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]"
                    style={tokenStyle(token)}
                  >
                    {token.content}
                  </span>
                ))}
                {tokens.length === 0 && "\n"}
              </span>
            </div>
          );
        })}
      </code>
    </pre>
  );
}
