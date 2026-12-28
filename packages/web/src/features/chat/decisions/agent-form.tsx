/** Edits one agent of a proposed split in place. */
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useModels } from "@/features/run-settings/queries";
import { modelKey } from "@/features/run-settings/run-settings";
import type { DraftAgent } from "./split-draft";

/** The select value for "not set": a select item cannot have an empty one. */
const UNSET = "unset";

type Option = { readonly value: string; readonly label: string };

const MODE_LABEL = { discuss: "Discuss", build: "Build" } as const;

function LabelledSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 basis-36 flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full min-w-0 pointer-coarse:h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function Labelled({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children(id)}
    </div>
  );
}

export function AgentForm({
  agent,
  profiles,
  projectId,
  onDone,
  onCancel,
}: {
  agent: DraftAgent;
  profiles: readonly string[];
  projectId: string | undefined;
  onDone: (agent: DraftAgent) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(agent);
  const listed = useModels({ projectId, enabled: true }).data?.models ?? [];
  const models = listed.map((model) => ({ value: modelKey(model), label: model.shortName }));
  const { model, profile } = draft;
  if (model !== undefined && !models.some(({ value }) => value === model)) {
    models.unshift({ value: model, label: model });
  }
  const isComplete = draft.title.trim() !== "" && draft.brief.trim() !== "";

  const pickModel = (value: string) =>
    setDraft(({ model: _old, ...rest }) => (value === UNSET ? rest : { ...rest, model: value }));
  // The old profile's model and skills go with it.
  const pickProfile = (value: string) =>
    setDraft(({ profile: _old, model: _model, skills: _skills, ...rest }) =>
      value === UNSET ? rest : { ...rest, profile: value },
    );

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape in any field cancels.
    <form
      aria-label={`Edit ${agent.title}`}
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (isComplete) {
          const { doneWhen = [], ...rest } = draft;
          const checks = doneWhen.map((line) => line.trim()).filter((line) => line !== "");
          onDone({
            ...rest,
            title: draft.title.trim(),
            brief: draft.brief.trim(),
            ...(checks.length === 0 ? {} : { doneWhen: checks }),
          });
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) onCancel();
      }}
    >
      <Labelled label="Title">
        {(id) => (
          <Input
            id={id}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the user pressed Edit; the field is the target
            autoFocus
            maxLength={200}
            value={draft.title}
            onChange={({ target }) => setDraft((old) => ({ ...old, title: target.value }))}
          />
        )}
      </Labelled>
      <Labelled label="Task">
        {(id) => (
          <Textarea
            id={id}
            className="max-h-60"
            value={draft.brief}
            onChange={({ target }) => setDraft((old) => ({ ...old, brief: target.value }))}
          />
        )}
      </Labelled>
      <Labelled label="Done when, one per line">
        {(id) => (
          <Textarea
            id={id}
            className="max-h-40"
            value={(draft.doneWhen ?? []).join("\n")}
            onChange={({ target }) =>
              setDraft((old) => ({ ...old, doneWhen: target.value.split("\n") }))
            }
          />
        )}
      </Labelled>
      <div className="flex flex-wrap gap-3">
        <LabelledSelect
          label="Mode"
          value={draft.mode}
          options={ThreadModeSchema.options.map((mode) => ({
            value: mode,
            label: MODE_LABEL[mode],
          }))}
          onChange={(value) => {
            const mode = ThreadModeSchema.safeParse(value);
            if (mode.success) setDraft((old) => ({ ...old, mode: mode.data }));
          }}
        />
        <LabelledSelect
          label="Model"
          value={model ?? UNSET}
          options={[
            {
              value: UNSET,
              label: profile === undefined ? "Same as this session" : "The profile’s",
            },
            ...models,
          ]}
          onChange={pickModel}
        />
        {profiles.length === 0 ? null : (
          <LabelledSelect
            label="Profile"
            value={profile ?? UNSET}
            options={[
              { value: UNSET, label: "None" },
              ...profiles.map((name) => ({ value: name, label: name })),
            ]}
            onChange={pickProfile}
          />
        )}
      </div>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          className="pointer-coarse:h-11"
          disabled={!isComplete}
        >
          Done
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
