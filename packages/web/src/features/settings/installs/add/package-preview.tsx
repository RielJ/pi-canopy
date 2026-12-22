import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import type { PackagePreview, PackageProvides } from "@pi-canopy/shared/installs/install";
import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { PreviewFacts, type InstallChoices } from "./preview-facts";

const count = new Intl.NumberFormat("en");

/** Only http(s) links are rendered as links; anything else (e.g. `javascript:`) stays text (§8). */
export function safeHref(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * The package preview (W3.3–W3.4, FR-9, FR-14): what the package adds, its `pi` manifest,
 * dependencies and scripts. Lifecycle scripts are flagged and run only when the user turns on
 * "Run install scripts" (off by default).
 */
export function PackagePreviewStep({
  preview,
  initial,
  onBack,
  onInstall,
}: {
  preview: PackagePreview;
  /** Choices to restore when the user steps back from the global confirmation. */
  initial?: InstallChoices;
  onBack: () => void;
  onInstall: (choices: InstallChoices) => void;
}) {
  const switchId = useId();
  const [scriptsAllowed, setScriptsAllowed] = useState(initial?.scriptsAllowed ?? false);
  const lifecycle = preview.scripts.filter((script) => script.lifecycle);
  const href = safeHref(preview.repositoryUrl);
  const deps = Object.entries(preview.dependencies);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="font-medium break-all">{preview.name}</h3>
        {preview.description.length > 0 ? (
          <p className="text-sm text-muted-foreground">{preview.description}</p>
        ) : null}
      </div>
      <PreviewFacts
        facts={[
          { label: "Source", value: preview.source },
          {
            label: "Downloads",
            value:
              preview.weeklyDownloads === null
                ? "Unknown"
                : `${count.format(preview.weeklyDownloads)} a week`,
          },
          { label: "Writes", value: preview.targetPath },
        ]}
      />
      {href !== null ? (
        <Button asChild variant="link" size="sm" className="-ml-2.5 self-start">
          <a href={href} target="_blank" rel="noopener noreferrer">
            Repository
            <ExternalLinkIcon data-icon="inline-end" />
          </a>
        </Button>
      ) : null}

      <Section title="Adds">
        <Provides provides={preview.provides} />
        {preview.provides.prompts + preview.provides.themes > 0 ? (
          <p className="text-xs text-muted-foreground">
            Prompts and themes are used by the pi CLI only.
          </p>
        ) : null}
      </Section>

      <Section title="Manifest">
        {preview.manifest === null ? (
          <p className="text-sm text-muted-foreground">The package has no pi manifest.</p>
        ) : (
          <Code>{JSON.stringify(preview.manifest, null, 2)}</Code>
        )}
      </Section>

      <Section title={`Dependencies (${deps.length})`}>
        {deps.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul className="flex flex-col gap-0.5 font-mono text-xs break-all">
            {deps.map(([name, range]) => (
              <li key={name}>
                {name} <span className="text-muted-foreground">{range}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Scripts">
        {preview.scripts.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul aria-label="Scripts" className="flex min-w-0 flex-col gap-2">
            {preview.scripts.map((script) => (
              <li key={script.name} className="flex min-w-0 flex-col gap-1">
                <span className="flex items-center gap-2 text-sm">
                  <span className="font-medium break-all">{script.name}</span>
                  {script.lifecycle ? <Badge variant="destructive">Runs on install</Badge> : null}
                </span>
                <code className="font-mono text-xs break-all text-muted-foreground">
                  {script.command}
                </code>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {lifecycle.length > 0 ? (
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={switchId}>Run install scripts</FieldLabel>
            <FieldDescription>
              Off: {lifecycle.map((script) => script.name).join(", ")} will not run. The package may
              not work without them.
            </FieldDescription>
          </FieldContent>
          <Switch id={switchId} checked={scriptsAllowed} onCheckedChange={setScriptsAllowed} />
        </Field>
      ) : null}
      {scriptsAllowed && lifecycle.length > 0 ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Install scripts run code on this computer</AlertTitle>
          <AlertDescription>
            They run as you, with access to your files and network, before you can try the package.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button
          type="button"
          onClick={() => onInstall({ scriptsAllowed: lifecycle.length > 0 && scriptsAllowed })}
        >
          Install
        </Button>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Code({ children }: { children: string }) {
  return (
    <pre
      // A scrollable region must take focus, so a keyboard user can scroll it.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="max-h-48 overflow-auto overscroll-contain rounded-md bg-muted p-3 font-mono text-xs leading-5"
    >
      {children}
    </pre>
  );
}

const PROVIDE_LABELS: ReadonlyArray<readonly [keyof PackageProvides, string, string]> = [
  ["extensions", "extension", "extensions"],
  ["skills", "skill", "skills"],
  ["prompts", "prompt", "prompts"],
  ["themes", "theme", "themes"],
];

function Provides({ provides }: { provides: PackageProvides }) {
  const parts = PROVIDE_LABELS.filter(([key]) => provides[key] > 0);
  if (parts.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing pi can load.</p>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {parts.map(([key, one, many]) => (
        <Badge key={key} variant="secondary">
          {provides[key]} {provides[key] === 1 ? one : many}
        </Badge>
      ))}
    </div>
  );
}
