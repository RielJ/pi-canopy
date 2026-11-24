import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { ResponsivePanel, type PanelState } from "@/components/ui/responsive-panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import type { ChatListItem, ModelInfo } from "@pi-canopy/shared/api/views";
import {
  BuildExecutionSchema,
  NeedsYouModeSchema,
  ThinkingLevelSchema,
  type ModelRef,
  type ThinkingLevel,
} from "@pi-canopy/shared/threads/run-settings";
import { ThreadModeSchema, type ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useModels, usePatchRunSettings, useStartBuild } from "./queries";
import {
  MAX_EXTRA_INSTRUCTIONS,
  draftOf,
  modelKey,
  submitPlan,
  type RunSettingsDraft,
} from "./run-settings";

const MODE_LABEL: Record<ThreadMode, string> = { discuss: "Discuss", build: "Build" };

const PHASE_TEXT: Record<ThreadMode, string> = {
  discuss: "Read-only: the agent reads files and plans without editing the repo.",
  build: "The agent edits files in this thread's own worktree.",
};

const EXECUTION_TEXT = {
  queued: "Waits for a build slot.",
  off_queue: "Starts at once and doesn't count against the build cap.",
} as const;

const THINKING_LABEL: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The Select value for "no thinking level set": the model's default applies. */
const MODEL_DEFAULT = "default";

/**
 * The composer's mode chip (spec §1): shows the thread's mode and opens Run settings. The label
 * hides on a narrow composer, so Stop, Send and ⋯ never get pushed out.
 */
export function ModeChip({
  mode,
  onOpen,
  disabled,
}: {
  mode: ThreadMode;
  onOpen: (trigger: HTMLElement) => void;
  disabled?: boolean;
}) {
  const label = MODE_LABEL[mode];
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={`Run settings: ${label}`}
      title="Run settings"
      disabled={disabled}
      className={cn(
        "h-9 shrink-0 gap-1.5 px-1.5 text-sm font-medium",
        mode === "build" ? "text-primary hover:text-primary" : "text-muted-foreground",
      )}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <SlidersHorizontalIcon aria-hidden className="size-4" />
      <span className="sr-only @sm:not-sr-only">{label}</span>
    </Button>
  );
}

/**
 * W10.3 Run settings: phase, build execution, auto-complete, and (under Advanced) model,
 * thinking level, Needs-you mode and extra instructions. A popover over `anchor` (the mode chip)
 * on a wide screen, a bottom sheet on a phone. Save sends only what changed.
 */
export function RunSettingsPanel({
  panel,
  thread,
  anchor,
}: {
  panel: PanelState;
  /** Undefined until the thread list loads; the panel can't open before then. */
  thread: ChatListItem | undefined;
  anchor: ReactNode;
}) {
  return (
    <ResponsivePanel
      panel={panel}
      title="Run settings"
      description="How this thread's agent runs: phase, build execution, model and instructions."
      anchor={anchor}
    >
      {thread === undefined ? null : (
        <RunSettingsForm thread={thread} onDone={() => panel.setOpen(false)} />
      )}
    </ResponsivePanel>
  );
}

/** Mounted on open, so every open starts from the thread as it is now. */
function RunSettingsForm({ thread, onDone }: { thread: ChatListItem; onDone: () => void }) {
  const [draft, setDraft] = useState<RunSettingsDraft>(() => draftOf(thread));
  const [advanced, setAdvanced] = useState(false);
  const save = usePatchRunSettings(thread.id);
  const start = useStartBuild(thread.id);
  const requestId = useRequestId();
  const sendRequestId = useRequestId();
  const ids = {
    phase: useId(),
    execution: useId(),
    autoComplete: useId(),
    model: useId(),
    thinking: useId(),
    needsYou: useId(),
    instructions: useId(),
  };
  const update = (change: Partial<RunSettingsDraft>) => setDraft((d) => ({ ...d, ...change }));
  const plan = submitPlan(thread, draft);
  const tooLong = draft.extraInstructions.trim().length > MAX_EXTRA_INSTRUCTIONS;
  const isBranch = thread.parentId !== null;
  const pending = save.isPending || start.isPending;

  const submit = () => {
    if (tooLong || pending) return;
    switch (plan.kind) {
      case "none":
        return;
      case "save":
        save.mutate(
          { ...plan.body, requestId: requestId(plan.body) },
          {
            onSuccess: () => {
              toast.success("Run settings saved");
              onDone();
            },
          },
        );
        return;
      case "startBuild":
        start.mutate(
          {
            body: plan.body,
            patchRequestId: requestId(plan.body),
            sendRequestId: sendRequestId(plan),
          },
          { onSuccess: onDone },
        );
        return;
      default: {
        const unreachable: never = plan;
        return unreachable;
      }
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field>
        <SectionLabel id={ids.phase}>Phase</SectionLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={ids.phase}
          value={draft.mode}
          onValueChange={(value) => {
            const mode = ThreadModeSchema.safeParse(value);
            if (mode.success) update({ mode: mode.data });
          }}
        >
          <ToggleGroupItem value="discuss">Discuss</ToggleGroupItem>
          <ToggleGroupItem value="build">Build</ToggleGroupItem>
        </ToggleGroup>
        <FieldDescription>{PHASE_TEXT[draft.mode]}</FieldDescription>
      </Field>

      <Field>
        <SectionLabel id={ids.execution}>Build execution</SectionLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={ids.execution}
          value={draft.buildExecution}
          onValueChange={(value) => {
            const execution = BuildExecutionSchema.safeParse(value);
            if (execution.success) update({ buildExecution: execution.data });
          }}
        >
          <ToggleGroupItem value="queued">Queued</ToggleGroupItem>
          <ToggleGroupItem value="off_queue">Off-queue</ToggleGroupItem>
        </ToggleGroup>
        <FieldDescription>
          {EXECUTION_TEXT[draft.buildExecution]} Every build runs in its own worktree.
        </FieldDescription>
      </Field>

      {isBranch ? (
        <Field orientation="horizontal">
          <Checkbox
            id={ids.autoComplete}
            checked={draft.autoComplete}
            onCheckedChange={(checked) => update({ autoComplete: checked === true })}
          />
          <FieldContent>
            <FieldLabel htmlFor={ids.autoComplete} className="font-normal">
              Auto-complete branch when build succeeds
            </FieldLabel>
            <FieldDescription>
              When a build run ends without a failure, the agent writes its handback summary and the
              branch is marked done.
            </FieldDescription>
          </FieldContent>
        </Field>
      ) : null}

      <Collapsible open={advanced} onOpenChange={setAdvanced}>
        <CollapsibleTrigger className="group flex min-h-9 items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <ChevronRightIcon
            aria-hidden
            className="size-4 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
          Advanced
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4 pt-3">
          <ModelField
            id={ids.model}
            value={draft.model}
            enabled={advanced}
            onChange={(model) => update({ model })}
          />
          <Field>
            <FieldLabel htmlFor={ids.thinking}>Thinking level</FieldLabel>
            <Select
              value={draft.thinkingLevel ?? MODEL_DEFAULT}
              onValueChange={(value) => {
                const level = ThinkingLevelSchema.safeParse(value);
                update({ thinkingLevel: level.success ? level.data : null });
              }}
            >
              <SelectTrigger id={ids.thinking} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={MODEL_DEFAULT}>Model default</SelectItem>
                {ThinkingLevelSchema.options.map((level) => (
                  <SelectItem key={level} value={level}>
                    {THINKING_LABEL[level]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.needsYou}>When the agent needs you</FieldLabel>
            <Select
              value={draft.needsYouMode}
              onValueChange={(value) => {
                const mode = NeedsYouModeSchema.safeParse(value);
                if (mode.success) update({ needsYouMode: mode.data });
              }}
            >
              <SelectTrigger id={ids.needsYou} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="ask_user">Ask with a question card</SelectItem>
                <SelectItem value="text">Ask in the reply text</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field data-invalid={tooLong ? true : undefined}>
            <FieldLabel htmlFor={ids.instructions}>Extra instructions</FieldLabel>
            <Textarea
              id={ids.instructions}
              rows={3}
              value={draft.extraInstructions}
              aria-invalid={tooLong ? true : undefined}
              placeholder="Optional: added to the agent's system context"
              onChange={(event) => update({ extraInstructions: event.target.value })}
            />
            <FieldError>
              {tooLong
                ? `Keep it under ${MAX_EXTRA_INSTRUCTIONS.toLocaleString("en-US")} characters.`
                : null}
            </FieldError>
          </Field>
        </CollapsibleContent>
      </Collapsible>

      <div className="flex justify-end">
        <Button type="submit" disabled={plan.kind === "none" || tooLong || pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {plan.kind === "startBuild" ? "Start build" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function SectionLabel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </span>
  );
}

/** The model picker. Loads `/models` once Advanced opens; keeps the current model if unlisted. */
function ModelField({
  id,
  value,
  enabled,
  onChange,
}: {
  id: string;
  value: ModelRef | null;
  enabled: boolean;
  onChange: (model: ModelRef) => void;
}) {
  const models = useModels({ enabled });
  const listed: readonly ModelInfo[] = models.data?.models ?? [];
  const options: { key: string; ref: ModelRef; label: string }[] = listed.map((model) => ({
    key: modelKey(model),
    ref: { provider: model.provider, id: model.id },
    label: model.name,
  }));
  if (value !== null && !options.some((option) => option.key === modelKey(value))) {
    options.unshift({ key: modelKey(value), ref: value, label: value.id });
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>Model</FieldLabel>
      <Select
        value={value === null ? "" : modelKey(value)}
        onValueChange={(key) => {
          const option = options.find((o) => o.key === key);
          if (option !== undefined) onChange(option.ref);
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={models.isPending ? "Loading models…" : "No model set"} />
        </SelectTrigger>
        <SelectContent position="popper">
          {options.map((option) => (
            <SelectItem key={option.key} value={option.key}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {models.isError ? <FieldError>Couldn't load the model list.</FieldError> : null}
    </Field>
  );
}
