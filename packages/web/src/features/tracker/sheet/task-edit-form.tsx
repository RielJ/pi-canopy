import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTaskWrites } from "@/features/tasks/queries";
import { KIND_LABELS } from "@/features/tasks/task-kind";
import { errorMessage } from "@/lib/api/errors";
import {
  TASK_KINDS,
  TaskEditSchema,
  type TaskKind,
  type TaskPriority,
  type TaskRow,
} from "@pi-canopy/shared/contract/tasks/task";
import { useId, useState, type FormEvent } from "react";
import { PriorityPicker } from "../card/priority-picker";

/** `#sync, mobile` or `sync mobile` → `["sync", "mobile"]`. */
export function parseTagText(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, ""))
    .filter((tag) => tag !== "");
}

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, i) => tag === b[i]);

/** FR-R8 Edit: title, kind, priority, tags and body. Only changed fields are sent; the slug stays. */
export function TaskEditForm({
  projectId,
  task,
  onDone,
}: {
  projectId: string;
  task: TaskRow;
  onDone(): void;
}) {
  const id = useId();
  const { patch } = useTaskWrites(projectId);
  const [title, setTitle] = useState(task.title);
  const [kind, setKind] = useState<TaskKind>(task.kind);
  const [priority, setPriority] = useState<TaskPriority | undefined>(task.priority);
  const [tags, setTags] = useState(task.tags.map((tag) => `#${tag}`).join(" "));
  const [body, setBody] = useState(task.body);
  const [invalid, setInvalid] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const nextTags = parseTagText(tags);
    const candidate = {
      ...(title.trim() === task.title ? {} : { title }),
      ...(kind === task.kind ? {} : { kind }),
      // SP-26: null clears a priority the task had.
      ...(priority === task.priority ? {} : { priority: priority ?? null }),
      ...(sameTags(nextTags, task.tags) ? {} : { tags: nextTags }),
      ...(body === task.body ? {} : { body }),
    };
    if (Object.keys(candidate).length === 0) return onDone();
    const parsed = TaskEditSchema.safeParse(candidate);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? "Check the fields");
      return;
    }
    setInvalid(null);
    patch.mutate({ taskId: task.id, edit: parsed.data }, { onSuccess: onDone });
  };

  const error = invalid ?? (patch.isError ? errorMessage(patch.error) : null);
  return (
    <form onSubmit={submit} aria-label="Edit task" className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
          <Input
            id={`${id}-title`}
            value={title}
            required
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel id={`${id}-kind`}>Kind</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={1}
            aria-labelledby={`${id}-kind`}
            value={kind}
            onValueChange={(value) => {
              const next = TASK_KINDS.find((k) => k === value);
              if (next !== undefined) setKind(next);
            }}
          >
            {TASK_KINDS.map((k) => (
              <ToggleGroupItem key={k} value={k}>
                {KIND_LABELS[k]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <Field>
          <FieldLabel id={`${id}-priority`}>Priority</FieldLabel>
          <PriorityPicker value={priority} onChange={setPriority} labelledBy={`${id}-priority`} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-tags`}>Tags</FieldLabel>
          <Input
            id={`${id}-tags`}
            value={tags}
            placeholder="#sync #mobile"
            autoCapitalize="none"
            onChange={(event) => setTags(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-body`}>Description</FieldLabel>
          <Textarea
            id={`${id}-body`}
            value={body}
            rows={6}
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
        {error === null ? null : <FieldError>{error}</FieldError>}
      </FieldGroup>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={patch.isPending}>
          {patch.isPending ? <Spinner data-icon="inline-start" /> : null}
          Save
        </Button>
      </div>
    </form>
  );
}
