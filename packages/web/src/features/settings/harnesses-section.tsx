import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { HarnessEntry } from "@pi-canopy/shared/settings/harness-settings";
import { useHarnesses } from "./queries";
import { SettingsSection } from "./settings-section";

interface HarnessRow {
  readonly name: string;
  readonly label: string;
  readonly tone: "secondary" | "destructive";
  readonly summary: string;
  readonly fixHint?: string | undefined;
}

function rowOf(entry: HarnessEntry): HarnessRow {
  switch (entry.state) {
    case "ready": {
      const { harness, health } = entry.settings;
      const { state, summary, fixHint } = health;
      return state === "ok"
        ? { name: harness, label: "Ready", tone: "secondary", summary }
        : { name: harness, label: "Needs attention", tone: "destructive", summary, fixHint };
    }
    case "failed":
      return {
        name: entry.harness,
        label: "Did not load",
        tone: "destructive",
        summary: entry.reason,
        fixHint: entry.fixHint,
      };
    case "noSettings":
      return {
        name: entry.harness,
        label: "No settings",
        tone: "secondary",
        summary: entry.reason,
      };
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

/** Every harness this server has, with what is wrong and how to fix it when one is not usable. */
export function HarnessesSection() {
  const harnesses = useHarnesses();
  const rows = harnesses.data?.harnesses.map(rowOf);
  const canRetry = harnesses.isError || rows?.some((row) => row.tone === "destructive") === true;
  return (
    <SettingsSection
      id="harnesses"
      title="Harnesses"
      description="The coding agents this server runs."
      action={
        canRetry ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={harnesses.isFetching}
            onClick={() => void harnesses.refetch()}
          >
            {harnesses.isFetching ? <Spinner /> : null}
            Check again
          </Button>
        ) : undefined
      }
    >
      {harnesses.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(harnesses.error)}
        </p>
      ) : null}
      {harnesses.isPending ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Loading harnesses…
        </p>
      ) : null}
      {rows === undefined ? null : (
        <ul aria-label="Harnesses" className="flex flex-col divide-y rounded-lg border">
          {rows.map((row) => (
            <li key={row.name} className="flex min-w-0 flex-col gap-1 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{row.name}</span>
                <Badge variant={row.tone}>{row.label}</Badge>
              </div>
              <p className="text-pretty wrap-anywhere text-muted-foreground">{row.summary}</p>
              {row.fixHint === undefined ? null : (
                <p className="text-pretty wrap-anywhere">{row.fixHint}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
