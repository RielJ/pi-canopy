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
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import {
  BuildExecutionSchema,
  ThreadModeSchema,
  type ThreadMode,
} from "@pi-canopy/shared/contract/threads/thread-fields";
import { NeedsYouModeSchema } from "@pi-canopy/shared/contract/threads/thread-requests";
import { ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { usePatchRunSettings, useStartBuild } from "./queries";
import { MAX_EXTRA_INSTRUCTIONS, draftOf, submitPlan, type RunSettingsDraft } from "./run-settings";

const MODE_LABEL: Record<ThreadMode, string> = { discuss: "Discuss", build: "Build" };

const PHASE_TEXT: Record<ThreadMode, string> = {
  discuss:
    "The agent reads code and plans. Any edit goes to a separate edit worktree, not your checkout.",
  build: "The agent edits files in this thread's own worktree.",
};

const EXECUTION_TEXT = {
  queued: "Waits for a build slot.",
  off_queue: "Starts at once and doesn't count against the build cap.",
} as const;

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
 * W10.3 Run settings: phase, build execution, auto-complete, and (under Advanced) Needs-you
 * mode and extra instructions. The model and thinking level live on the composer's model chip. A popover over `anchor` (the mode chip)
 * on a wide screen, a bottom sheet on a phone. Save sends only what changed.
 */
export function RunSettingsPanel({
  panel,
  thread,
  anchor,
}: {
  panel: PanelState;
  /** Undefined until the thread list loads; the panel can't open before then. */
  thread: ThreadFacts | undefined;
  anchor: ReactNode;
}) {
  return (
    <ResponsivePanel
      panel={panel}
      title="Run settings"
      description="How this thread's agent runs: phase, build execution and instructions."
      anchor={anchor}
    >
      {thread === undefined ? null : (
        <RunSettingsForm thread={thread} onDone={() => panel.setOpen(false)} />
      )}
    </ResponsivePanel>
  );
}

/** Mounted on open, so every open starts from the thread as it is now. */
function RunSettingsForm({ thread, onDone }: { thread: ThreadFacts; onDone: () => void }) {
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
    <span id={id} className="section-label">
      {children}
    </span>
  );
}
