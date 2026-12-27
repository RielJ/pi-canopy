import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useModels } from "@/features/run-settings/queries";
import { useId } from "react";
import { INHERIT, modelKey, type GeneralDraft } from "./project-general";

/**
 * Name, base branch, default model and mode, and build limit (F1 step 3, FR-P8). Every field but
 * the name may stay empty, which inherits the global value.
 */
export function ProjectGeneralFields({
  projectId,
  draft,
  onChange,
  errors,
  buildCap,
}: {
  projectId: string;
  draft: GeneralDraft;
  onChange: (draft: GeneralDraft) => void;
  errors: Partial<Record<keyof GeneralDraft, string>>;
  buildCap: number;
}) {
  const id = useId();
  const models = useModels({ projectId, enabled: true });
  const set = <K extends keyof GeneralDraft>(key: K, value: GeneralDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const known = models.data?.models ?? [];
  // A saved model the server no longer lists stays selectable, so opening the form changes nothing.
  const missing =
    draft.defaultModel !== INHERIT &&
    !known.some((model) => modelKey(model) === draft.defaultModel);
  return (
    <FieldGroup className="gap-5">
      <Field data-invalid={errors.name !== undefined}>
        <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
        <Input
          id={`${id}-name`}
          value={draft.name}
          onChange={(event) => set("name", event.target.value)}
          aria-invalid={errors.name !== undefined}
          autoComplete="off"
          className="text-base md:text-sm"
        />
        <FieldError>{errors.name}</FieldError>
      </Field>
      <Field data-invalid={errors.baseBranch !== undefined}>
        <FieldLabel htmlFor={`${id}-branch`}>Base branch</FieldLabel>
        <Input
          id={`${id}-branch`}
          value={draft.baseBranch}
          onChange={(event) => set("baseBranch", event.target.value)}
          aria-invalid={errors.baseBranch !== undefined}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
          className="font-mono text-base md:text-sm"
        />
        <FieldDescription>Feature branches start here and merge back here.</FieldDescription>
        <FieldError>{errors.baseBranch}</FieldError>
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${id}-model`}>Default model</FieldLabel>
          <Select value={draft.defaultModel} onValueChange={(value) => set("defaultModel", value)}>
            <SelectTrigger id={`${id}-model`} className="w-full text-base md:text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={INHERIT}>Global default</SelectItem>
              {known.map((model) => (
                <SelectItem key={modelKey(model)} value={modelKey(model)}>
                  {model.name}
                </SelectItem>
              ))}
              {missing ? (
                <SelectItem value={draft.defaultModel}>{draft.defaultModel}</SelectItem>
              ) : null}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-mode`}>Default mode</FieldLabel>
          <Select
            value={draft.defaultMode}
            onValueChange={(value) =>
              set("defaultMode", value === "discuss" || value === "build" ? value : INHERIT)
            }
          >
            <SelectTrigger id={`${id}-mode`} className="w-full text-base md:text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={INHERIT}>Global default</SelectItem>
              <SelectItem value="discuss">Discuss</SelectItem>
              <SelectItem value="build">Build</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field data-invalid={errors.buildLimit !== undefined}>
        <FieldLabel htmlFor={`${id}-limit`}>Build limit</FieldLabel>
        <Input
          id={`${id}-limit`}
          inputMode="numeric"
          pattern="[0-9]*"
          placeholder={String(buildCap)}
          value={draft.buildLimit}
          onChange={(event) => set("buildLimit", event.target.value)}
          aria-invalid={errors.buildLimit !== undefined}
          // The vertical Field stretches every child (`*:w-full`); max-width still applies.
          className="max-w-28 text-base tabular-nums md:text-sm"
        />
        <FieldDescription>
          Agents each tree in this project runs at once. The rest wait. Empty uses the default (
          {buildCap}).
        </FieldDescription>
        <FieldError>{errors.buildLimit}</FieldError>
      </Field>
    </FieldGroup>
  );
}
