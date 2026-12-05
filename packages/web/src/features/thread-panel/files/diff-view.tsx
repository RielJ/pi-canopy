import { Button } from "@/components/ui/button";
import { fetchFile } from "@/features/files/api";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { languageForPath } from "@/features/files/file-language";
import { CodeLines, fileQueryKey } from "@/features/files/file-viewer";
import { useHighlighted } from "@/features/files/use-highlighted";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import type { StructuredPatchHunk } from "diff";
import { XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { HighlightToken } from "streamdown";
import { useThreadStats } from "../overview/queries";
import { changedLines, hunkRows, parseDiff, type DiffFile, type DiffRow } from "./files-model";
import { useThreadDiff } from "./queries";

/** The token styles the file viewer uses, so a diff reads the same as the full file. */
function tokenStyle(token: HighlightToken): Record<string, string> {
  const style: Record<string, string> = {};
  if (token.color !== undefined) style["--sdm-c"] = token.color;
  for (const [key, value] of Object.entries(token.htmlStyle ?? {})) {
    if (key === "color") style["--sdm-c"] = value;
    else if (key !== "background-color") style[key] = value;
  }
  return style;
}

const ROW_TINT = {
  context: "",
  added: "bg-emerald-500/10",
  removed: "bg-red-500/10",
} as const satisfies Record<DiffRow["kind"], string>;

const SIGN = { context: " ", added: "+", removed: "−" } as const satisfies Record<
  DiffRow["kind"],
  string
>;

function oldLineOf(row: DiffRow): number | undefined {
  return row.kind === "added" ? undefined : row.oldLine;
}

function newLineOf(row: DiffRow): number | undefined {
  return row.kind === "removed" ? undefined : row.newLine;
}

/** One hunk: its `@@` header, then each line with old and new numbers, highlighted as a block. */
function Hunk({ hunk, path }: { hunk: StructuredPatchHunk; path: string }) {
  const rows = useMemo(() => hunkRows(hunk), [hunk]);
  const code = useMemo(() => rows.map((row) => row.text).join("\n"), [rows]);
  const highlighted = useHighlighted(code, languageForPath(path));
  const widest = Math.max(hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines);
  const gutter = `${String(widest).length}ch`;
  return (
    <>
      <div className="sticky left-0 bg-muted/60 px-2 py-0.5 text-muted-foreground select-none">
        @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
      </div>
      {rows.map((row, index) => {
        const tokens = highlighted.tokens[index] ?? [];
        return (
          <div
            key={index}
            data-testid="diff-line"
            data-kind={row.kind}
            className={cn("flex pr-4", ROW_TINT[row.kind])}
          >
            <span
              aria-hidden
              className="shrink-0 pr-2 pl-2 text-right text-muted-foreground/70 select-none"
              style={{ width: gutter, boxSizing: "content-box" }}
            >
              {oldLineOf(row)}
            </span>
            <span
              aria-hidden
              className="shrink-0 pr-2 text-right text-muted-foreground/70 select-none"
              style={{ width: gutter, boxSizing: "content-box" }}
            >
              {newLineOf(row)}
            </span>
            <span
              aria-hidden
              className={cn(
                "w-4 shrink-0 select-none",
                row.kind === "added" && "text-emerald-700 dark:text-emerald-400",
                row.kind === "removed" && "text-red-700 dark:text-red-400",
              )}
            >
              {SIGN[row.kind]}
            </span>
            <span className="whitespace-pre">
              {tokens.length === 0
                ? row.text === ""
                  ? "\n"
                  : row.text
                : tokens.map((token, tokenIndex) => (
                    <span
                      key={tokenIndex}
                      className="text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]"
                      style={tokenStyle(token)}
                    >
                      {token.content}
                    </span>
                  ))}
            </span>
          </div>
        );
      })}
    </>
  );
}

function Hunks({ file }: { file: DiffFile }) {
  if (file.binary) return <Notice text="Binary file changed" />;
  if (file.hunks.length === 0) {
    return (
      <Notice text={file.change === "renamed" ? "Renamed without changes" : "No line changes"} />
    );
  }
  return (
    <pre className="min-w-max py-2 font-mono text-small leading-5">
      <code>
        {file.hunks.map((hunk, index) => (
          <Hunk key={index} hunk={hunk} path={file.path} />
        ))}
      </code>
    </pre>
  );
}

/** The file as the thread's agent sees it, with the diff's added lines marked (SP-19). */
function FullFile({ threadId, file }: { threadId: string; file: DiffFile }) {
  const query = useQuery({
    queryKey: fileQueryKey(threadId, file.path),
    queryFn: ({ signal }) => fetchFile({ threadId, path: file.path, signal }),
  });
  const marked = useMemo(() => changedLines(file), [file]);
  if (query.isPending) return <Notice text="Loading…" />;
  if (query.isError)
    return <Notice text={`Couldn't load the file: ${errorMessage(query.error)}`} />;
  const result = query.data;
  if (result.kind === "secret") return <Notice text="Hidden: this file may contain secrets." />;
  if (result.kind !== "file") return <Notice text="Couldn't open the file." />;
  if (result.file.binary) return <Notice text="Binary file changed" />;
  return (
    <CodeLines code={result.file.content} path={file.path} lines={undefined} marked={marked} />
  );
}

function Notice({ text }: { text: string }) {
  return <p className="px-4 py-6 text-sm text-muted-foreground">{text}</p>;
}

/**
 * A changed file's diff over the chat column (SP-18 to SP-21): the path (`old → new` on a rename),
 * the node, `+/−` counts, Copy path, a toggle to the full file and Close. Esc closes it.
 */
export function DiffView({
  threadId,
  path,
  activityAt,
  nodeTitle,
  onClose,
}: {
  threadId: string;
  path: string;
  /** The thread's activity time, so the diff shares the Files tab's cached query. */
  activityAt: number | undefined;
  nodeTitle: string | undefined;
  onClose: () => void;
}) {
  const diff = useThreadDiff({ threadId, activityAt });
  const stats = useThreadStats({ threadId, activityAt });
  const owns = stats.data?.owns;
  const file = useMemo(
    () =>
      diff.data === undefined
        ? undefined
        : parseDiff(diff.data, owns).find((each) => each.path === path),
    [diff.data, owns, path],
  );
  const [view, setView] = useState<"diff" | "file">("diff");
  const canShowFile = file !== undefined && !file.binary && file.change !== "deleted";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div role="region" aria-label={`Changes in ${path}`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate font-mono text-small" title={path}>
            {file?.oldPath === undefined ? path : `${file.oldPath} → ${path}`}
          </h2>
          <p className="flex gap-2 text-xs text-muted-foreground">
            {nodeTitle === undefined ? null : <span className="truncate">{nodeTitle}</span>}
            {file === undefined || file.binary ? null : (
              <span className="shrink-0 font-mono tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span>{" "}
                <span className="text-red-600 dark:text-red-400">−{file.removed}</span>
              </span>
            )}
          </p>
        </div>
        {canShowFile ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-pressed={view === "file"}
            onClick={() => setView((was) => (was === "diff" ? "file" : "diff"))}
          >
            Full file
          </Button>
        ) : null}
        <CopyButton label="Copy path" copy={() => copyText(path)} />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close diff"
          title="Close (Esc)"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {diff.data === undefined ? (
          diff.isError ? (
            <Notice text={`Couldn't load the changes: ${errorMessage(diff.error)}`} />
          ) : (
            <Notice text="Loading…" />
          )
        ) : file === undefined ? (
          <Notice text="This file has no changes in this thread." />
        ) : view === "file" && canShowFile ? (
          <FullFile threadId={threadId} file={file} />
        ) : (
          <Hunks file={file} />
        )}
      </div>
    </div>
  );
}
