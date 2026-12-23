import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  WorktreeSetupSchema,
  type ProjectSetupView,
} from "@pi-canopy/shared/project-setup/project-setup";
import { useId, useState, type ReactNode } from "react";
import { DetectedHint } from "./detected-hint";
import { detectedFiles, detectedValue, type WorktreeDraft } from "./setup-draft";

/** The install command and the files a new worktree gets from the main checkout (PS-5). */
export function WorktreeFields({
  view,
  draft,
  onChange,
  note,
}: {
  view: Pick<ProjectSetupView, "detected">;
  draft: WorktreeDraft;
  onChange: (draft: WorktreeDraft) => void;
  /** Under a field: what the setup agent proposes there. */
  note?: (field: "install" | "copyFile") => ReactNode;
}) {
  const id = useId();
  // A file taken off the list stays visible, so it can be put back.
  const [seen, setSeen] = useState<readonly string[]>(() => [
    ...new Set([...detectedFiles(view), ...draft.copyFiles]),
  ]);
  const known = [...new Set([...seen, ...draft.copyFiles])];
  const [adding, setAdding] = useState("");
  const [problem, setProblem] = useState<string>();
  const setCopied = (file: string, copied: boolean) =>
    onChange({
      ...draft,
      copyFiles: copied
        ? [...draft.copyFiles.filter((one) => one !== file), file]
        : draft.copyFiles.filter((one) => one !== file),
    });
  const add = () => {
    const parsed = WorktreeSetupSchema.shape.copyFiles.element.safeParse(adding);
    if (!parsed.success) {
      setProblem("Enter a path inside the repo, such as packages/web/.env.local.");
      return;
    }
    const file = parsed.data;
    setProblem(undefined);
    setAdding("");
    setSeen((files) => (files.includes(file) ? files : [...files, file]));
    setCopied(file, true);
  };
  return (
    <FieldGroup className="gap-5">
      <Field>
        <FieldLabel htmlFor={`${id}-install`}>Install command</FieldLabel>
        <Input
          id={`${id}-install`}
          value={draft.install}
          onChange={(event) => onChange({ ...draft, install: event.target.value })}
          placeholder="No command"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
          className="font-mono text-base md:text-sm"
        />
        <FieldDescription>
          <DetectedHint
            detected={detectedValue(view, "install")}
            value={draft.install}
            onUse={(install) => onChange({ ...draft, install })}
          />
        </FieldDescription>
        {note?.("install")}
      </Field>
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">Files to copy</legend>
        <p className="text-sm text-pretty text-muted-foreground">
          Copied from the main checkout when git ignores them, so secrets are never committed.
        </p>
        {known.length === 0 ? null : (
          <ul aria-label="Files to copy" className="flex flex-col divide-y rounded-lg border">
            {known.map((file) => (
              <li key={file}>
                <label className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2">
                  <Checkbox
                    checked={draft.copyFiles.includes(file)}
                    onCheckedChange={(checked) => setCopied(file, checked === true)}
                  />
                  <code className="min-w-0 font-mono text-xs wrap-anywhere">{file}</code>
                </label>
              </li>
            ))}
          </ul>
        )}
        {note?.("copyFile")}
        <Field data-invalid={problem !== undefined || undefined}>
          <FieldLabel htmlFor={`${id}-file`} className="sr-only">
            Another file to copy
          </FieldLabel>
          <div className="flex gap-2">
            <Input
              id={`${id}-file`}
              value={adding}
              aria-invalid={problem !== undefined || undefined}
              placeholder="packages/web/.env.local"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 font-mono text-base md:text-sm"
              onChange={(event) => setAdding(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                // Enter adds the file; it does not send the form around it.
                event.preventDefault();
                add();
              }}
            />
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              disabled={adding.trim() === ""}
              onClick={add}
            >
              Add file
            </Button>
          </div>
          <FieldError>{problem}</FieldError>
        </Field>
      </fieldset>
    </FieldGroup>
  );
}
