import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";

export function SaveRow({
  dirty,
  saving,
  error,
  label,
}: {
  dirty: boolean;
  saving: boolean;
  error: unknown;
  label: string;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
      {error ? (
        <p role="alert" className="text-sm text-destructive sm:mr-auto">
          {errorMessage(error)}
        </p>
      ) : null}
      {/* Filled only with changes to save, so a clean form never shows a dimmed primary. */}
      <Button
        type="submit"
        variant={dirty ? "default" : "secondary"}
        disabled={!dirty || saving}
        className="h-11 md:h-9"
      >
        {saving ? <Spinner /> : null}
        {label}
      </Button>
    </div>
  );
}

/** A tab whose settings are loading, or failed to load with Retry. */
export function TabStatus({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      {error ? (
        <>
          <p role="alert" className="text-center wrap-break-word text-destructive">
            {errorMessage(error)}
          </p>
          <Button type="button" variant="outline" className="h-11 md:h-8" onClick={onRetry}>
            Retry
          </Button>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
