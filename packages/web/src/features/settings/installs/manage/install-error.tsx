import { apiErrorOutputTail, errorMessage } from "@/lib/api/errors";

/**
 * A failed update or uninstall: the message, plus the last lines of install output when the
 * server sent them with `install_failed` (FR-31, at most 40 lines).
 */
export function InstallError({ error }: { error: unknown }) {
  if (!error) return null;
  const tail = apiErrorOutputTail(error);
  return (
    <div role="alert" className="flex min-w-0 flex-col gap-2 text-sm text-destructive">
      <p className="wrap-break-word">{errorMessage(error)}</p>
      {tail.length > 0 ? (
        <pre
          aria-label="Install output"
          className="max-h-48 overflow-auto overscroll-contain rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground"
        >
          {tail.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}
