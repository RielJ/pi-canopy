import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import type { InstallPreview } from "@pi-canopy/shared/installs/install";
import { TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { PreviewFacts, type InstallChoices, type PreviewFact } from "./preview-facts";

/** The paths a global install writes: each picked skill's folder (renamed), or pi's settings file. */
export function globalWrites(preview: InstallPreview, choices: InstallChoices): string[] {
  if (preview.kind === "package") return [preview.targetPath];
  return (choices.picks ?? []).flatMap((pick) => {
    const item = preview.items.find((candidate) => candidate.name === pick.name);
    if (item === undefined) return [];
    if (pick.rename === undefined) return [item.targetPath];
    return [`${item.targetPath.slice(0, item.targetPath.lastIndexOf("/") + 1)}${pick.rename}`];
  });
}

/**
 * W4: the separate confirmation before a global install. It names every path written, says the
 * user's pi CLI and every project load it (and, for a package, run its code), and shows the pinned
 * source. Install stays disabled until the box is ticked; focus starts on Cancel.
 */
export function GlobalConfirmStep({
  preview,
  choices,
  onCancel,
  onConfirm,
}: {
  preview: InstallPreview;
  choices: InstallChoices;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const checkboxId = useId();
  const [understood, setUnderstood] = useState(false);
  const writes = globalWrites(preview, choices);
  const pinned: PreviewFact =
    preview.kind === "skill"
      ? { label: "Commit", value: preview.commit.slice(0, 12), title: preview.commit }
      : { label: "Version", value: preview.version };
  const what = preview.kind === "skill" ? "skill" : "package";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>Install this {what} globally?</AlertTitle>
        <AlertDescription>
          {preview.kind === "skill"
            ? "Your own pi CLI sessions and every pi-canopy project will load it."
            : "Your own pi CLI sessions and every pi-canopy project will load it, and it runs code in all of them."}
        </AlertDescription>
      </Alert>
      <PreviewFacts facts={[{ label: "Source", value: preview.source }, pinned]} />
      <section aria-label="Writes" className="flex min-w-0 flex-col gap-1">
        <h3 className="text-sm font-medium">{writes.length === 1 ? "Writes" : "Writes to"}</h3>
        <ul className="flex flex-col gap-0.5 font-mono text-xs break-all">
          {writes.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      </section>
      {preview.kind === "package" && choices.scriptsAllowed ? (
        <p className="text-sm text-destructive">Its install scripts will run.</p>
      ) : null}
      <Field orientation="horizontal">
        <Checkbox
          id={checkboxId}
          checked={understood}
          onCheckedChange={(state) => setUnderstood(state === true)}
        />
        <FieldLabel htmlFor={checkboxId} className="font-normal">
          I understand this affects every project and my pi CLI.
        </FieldLabel>
      </Field>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {/* Default focus on the safe choice (W4). */}
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the dialog just opened; Cancel is the safe default. */}
        <Button type="button" variant="outline" autoFocus onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" variant="destructive" disabled={!understood} onClick={onConfirm}>
          Install globally
        </Button>
      </div>
    </div>
  );
}
