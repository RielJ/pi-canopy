import { cn } from "@/lib/utils";

type LineKind = "add" | "remove" | "hunk" | "file" | "context";

function lineKind(line: string): LineKind {
  if (line.startsWith("+++") || line.startsWith("---")) return "file";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

const LINE_CLASS = {
  add: "bg-status-done/15 text-foreground",
  remove: "bg-destructive/10 text-destructive",
  hunk: "text-muted-foreground",
  file: "font-medium text-foreground",
  context: "text-muted-foreground",
} as const satisfies Record<LineKind, string>;

/**
 * A unified diff (FR-26: `SKILL.md` for a skill; manifest, dependencies and scripts for a
 * package). Lines keep their `+`/`-` prefix, so the change reads without colour too. Long lines
 * wrap; the block scrolls inside a fixed height.
 */
export function UnifiedDiff({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, "").split("\n");
  if (diff.trim() === "") {
    return <p className="text-sm text-muted-foreground">No changes to show.</p>;
  }
  return (
    <pre
      aria-label="Changes"
      // A scrollable region must take focus, so a keyboard user can scroll it.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="max-h-[50dvh] min-w-0 overflow-auto rounded-md border bg-muted/30 py-1 font-mono text-xs leading-5"
    >
      {lines.map((line, index) => (
        <span
          data-change={lineKind(line)}
          // A diff can repeat a line verbatim; its position is its identity.
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          className={cn("block px-2 whitespace-pre-wrap wrap-anywhere", LINE_CLASS[lineKind(line)])}
        >
          {line === "" ? " " : line}
        </span>
      ))}
    </pre>
  );
}
