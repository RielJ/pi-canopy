import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import {
  MAX_PREVIEW_COMMANDS,
  type PreviewCommand,
  PreviewCommandSchema,
  PreviewCommandsSchema,
} from "@pi-canopy/shared/contract/previews/preview";
import type { ProjectSettingsView } from "@pi-canopy/shared/contract/settings/project-settings";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { usePutProjectSettings } from "./queries";
import { SettingsSection } from "./settings-section";

/**
 * Settings → Previews (`.pi/plans/preview-spec.md`): the long-running app commands a thread can
 * start from its side panel and open on the Mac or the phone. `{port}` in a command becomes the
 * port pi-canopy picks; `PORT` and `HOST` are set too.
 */
export function PreviewsSection({
  projectId,
  settings,
}: {
  projectId: string;
  settings: ProjectSettingsView;
}) {
  const save = usePutProjectSettings(projectId);
  const previews = settings.previews;
  const put = (next: PreviewCommand[]) => save.mutateAsync({ ...settings, previews: next });
  return (
    <SettingsSection
      id="previews"
      title="Previews"
      description="App commands a thread can run and open on your Mac or phone, such as pnpm dev. {port} becomes the port pi-canopy picks; PORT and HOST are set as well."
    >
      {previews.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {previews.map((preview) => (
            <li key={preview.name} className="flex min-w-0 items-center gap-3 py-1.5 pr-1 pl-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{preview.name}</span>
                <code className="font-mono text-xs wrap-anywhere text-muted-foreground">
                  {preview.cwd ? `${preview.cwd}$ ` : ""}
                  {preview.command}
                </code>
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={save.isPending}
                aria-label={`Remove ${preview.name}`}
                className="size-9 shrink-0 pointer-coarse:size-11"
                onClick={() => void put(previews.filter((each) => each.name !== preview.name))}
              >
                {save.isPending ? <Spinner /> : <XIcon aria-hidden />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {previews.length < MAX_PREVIEW_COMMANDS ? (
        <AddPreviewForm
          existing={previews}
          saving={save.isPending}
          onAdd={(preview) => put([...previews, preview])}
        />
      ) : null}
      {save.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error)}
        </p>
      ) : null}
    </SettingsSection>
  );
}

function AddPreviewForm({
  existing,
  saving,
  onAdd,
}: {
  existing: readonly PreviewCommand[];
  saving: boolean;
  onAdd: (preview: PreviewCommand) => Promise<unknown>;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [cwd, setCwd] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const parsed = PreviewCommandSchema.safeParse({
      name,
      command,
      ...(cwd.trim() === "" ? {} : { cwd }),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the fields");
      return;
    }
    if (!PreviewCommandsSchema.safeParse([...existing, parsed.data]).success) {
      setError(`A preview named ${parsed.data.name} exists already`);
      return;
    }
    setError(null);
    void onAdd(parsed.data).then(() => {
      setName("");
      setCommand("");
      setCwd("");
    });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-3 rounded-md border border-dashed p-3"
    >
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Preview name</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            placeholder="dev"
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-command`}>Preview command</FieldLabel>
          <Input
            id={`${id}-command`}
            value={command}
            placeholder="pnpm dev --port {port} --strictPort"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            onChange={(event) => setCommand(event.target.value)}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-cwd`}>Preview folder (optional)</FieldLabel>
        <Input
          id={`${id}-cwd`}
          value={cwd}
          placeholder="frontend"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onChange={(event) => setCwd(event.target.value)}
        />
      </Field>
      {error === null ? null : <FieldError>{error}</FieldError>}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={saving || name === "" || command === ""}>
          {saving ? <Spinner /> : <PlusIcon aria-hidden />}
          Add preview
        </Button>
      </div>
    </form>
  );
}
