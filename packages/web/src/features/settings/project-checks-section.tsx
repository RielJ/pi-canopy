import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectChecksView } from "@pi-canopy/shared/settings/project-settings";
import { useId, useState } from "react";
import { SaveRow, TabStatus } from "./settings-form-status";
import { useProjectCheckConfig, usePutProjectCheckConfig } from "./queries";
import { SettingsSection } from "./settings-section";

export function ProjectChecksSection({ projectId }: { projectId: string }) {
  const query = useProjectCheckConfig(projectId);
  if (query.data === undefined) {
    return (
      <SettingsSection
        title="Check reuse"
        description="Shared pi-check reuse and cache key settings. Blank lists inherit global rules."
      >
        <TabStatus error={query.error} onRetry={() => void query.refetch()} />
      </SettingsSection>
    );
  }
  if (!query.data.available) return <ChecksUnavailable />;
  return (
    <SettingsSection
      title="Check reuse"
      description="Shared pi-check reuse and cache key settings. Blank lists inherit global rules."
    >
      <ChecksForm
        key={JSON.stringify(query.data.config)}
        projectId={projectId}
        config={query.data.config}
      />
    </SettingsSection>
  );
}

function ChecksUnavailable() {
  return (
    <SettingsSection
      title="Check reuse"
      description="Shared pi-check reuse and cache key settings. Blank lists inherit global rules."
    >
      <p className="text-sm text-muted-foreground">
        Install pi-check in the Pi agent bin directory or on PATH to manage project check settings.
      </p>
    </SettingsSection>
  );
}

type ChecksDraft = {
  reuse: boolean;
  neverReuse: string;
  produces: string;
  keyEnv: string;
  extraKeyPaths: string;
};

function draftOf(config: ProjectChecksView): ChecksDraft {
  const text = (values: readonly string[] | undefined) => values?.join("\n") ?? "";
  return {
    reuse: config.reuse ?? true,
    neverReuse: text(config.neverReuse),
    produces: text(config.produces),
    keyEnv: text(config.keyEnv),
    extraKeyPaths: text(config.extraKeyPaths),
  };
}

function configOf(draft: ChecksDraft): ProjectChecksView {
  const optional = (text: string) => {
    const values = [
      ...new Set(
        text
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ];
    return values.length === 0 ? undefined : values;
  };
  const config: ProjectChecksView = { reuse: draft.reuse };
  const neverReuse = optional(draft.neverReuse);
  const produces = optional(draft.produces);
  const keyEnv = optional(draft.keyEnv);
  const extraKeyPaths = optional(draft.extraKeyPaths);
  if (neverReuse !== undefined) config.neverReuse = neverReuse;
  if (produces !== undefined) config.produces = produces;
  if (keyEnv !== undefined) config.keyEnv = keyEnv;
  if (extraKeyPaths !== undefined) config.extraKeyPaths = extraKeyPaths;
  return config;
}

function ChecksForm({ projectId, config }: { projectId: string; config: ProjectChecksView }) {
  const save = usePutProjectCheckConfig(projectId);
  const initial = draftOf(config);
  const [draft, setDraft] = useState(initial);
  const id = useId();
  const set = (key: keyof ChecksDraft, value: string | boolean) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(configOf(draft));
      }}
    >
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={`${id}-reuse`}>Reuse matching passes</FieldLabel>
          <FieldDescription>
            Use a recent pass when files, command, and environment still match.
          </FieldDescription>
        </FieldContent>
        <Switch
          id={`${id}-reuse`}
          checked={draft.reuse}
          onCheckedChange={(value) => set("reuse", value)}
        />
      </Field>
      <ListField
        id={`${id}-never`}
        label="Never reuse"
        description="Command patterns that always collect fresh evidence. One per line."
        value={draft.neverReuse}
        onChange={(value) => set("neverReuse", value)}
      />
      <ListField
        id={`${id}-produces`}
        label="Produced paths"
        description="Output globs included in the reuse scope. One per line."
        value={draft.produces}
        onChange={(value) => set("produces", value)}
      />
      <ListField
        id={`${id}-env`}
        label="Key environment"
        description="Environment variable names that change the cache key. One per line."
        value={draft.keyEnv}
        onChange={(value) => set("keyEnv", value)}
      />
      <ListField
        id={`${id}-paths`}
        label="Extra key paths"
        description="Additional files or folders included in the cache key. One per line."
        value={draft.extraKeyPaths}
        onChange={(value) => set("extraKeyPaths", value)}
      />
      <SaveRow
        dirty={dirty}
        saving={save.isPending}
        error={save.error}
        label="Save check settings"
      />
    </form>
  );
}

function ListField({
  id,
  label,
  description,
  value,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  value: string;
  onChange(value: string): void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        value={value}
        rows={3}
        spellCheck={false}
        className="font-mono text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>{description}</FieldDescription>
    </Field>
  );
}
