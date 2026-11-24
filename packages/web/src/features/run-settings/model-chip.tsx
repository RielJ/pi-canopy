import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { useRequestId } from "@/lib/use-request-id";
import type { ChatListItem, ModelInfo } from "@pi-canopy/shared/api/views";
import {
  ThinkingLevelSchema,
  type ModelRef,
  type ThinkingLevel,
} from "@pi-canopy/shared/threads/run-settings";
import { ChevronDownIcon, CpuIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { useModels, usePatchRunSettings } from "./queries";
import {
  hasRunningTurn,
  modelKey,
  modelOptions,
  modelShortName,
  type RunSettingsBody,
} from "./run-settings";

const THINKING_LABEL: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The radio value for "no thinking level set": the model's default applies. */
const MODEL_DEFAULT = "default";

const NEXT_MESSAGES_NOTE =
  "Applies to this thread's next messages. Earlier replies keep their model.";
const RUNNING_NOTE = "Applies from your next message. The reply running now keeps its model.";

/** Touch targets: menu rows grow to 40 px on a coarse pointer. */
const ITEM_CLASS = "pointer-coarse:min-h-10";

/**
 * The composer's model chip (DR.6): the thread's model, changeable per step of the conversation.
 * A pick PATCHes the thread's run settings at once; the server writes `settings.model` into the
 * agent on every send, so the next message runs on it and earlier replies keep theirs. The label
 * hides on a narrow composer, so Stop, Send and ⋯ never get pushed out.
 */
export function ModelChip({
  thread,
  disabled,
  running,
}: {
  thread: ChatListItem;
  disabled?: boolean;
  /** A turn is running now. Pass the composer's live run state; default: from `thread.status`. */
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Cached for minutes and shared with Run settings; names the default model when none is set.
  const models = useModels({ enabled: true });
  const listed: readonly ModelInfo[] = models.data?.models ?? [];
  const patch = usePatchRunSettings(thread.id);
  const requestId = useRequestId();
  const busy = running ?? hasRunningTurn(thread.status);

  const current = thread.settings.model;
  const shown = current ?? models.data?.defaultModel ?? null;
  const name = shown === null ? "Default model" : modelShortName(shown, listed);
  const options = modelOptions(current, listed);
  const providers = new Set(options.map((option) => option.provider));
  const thinking = thread.settings.thinkingLevel;

  const apply = (settings: RunSettingsBody["settings"], applied: string) => {
    if (patch.isPending) return;
    const body = { settings };
    patch.mutate(
      { ...body, requestId: requestId(body) },
      {
        onSuccess: () => {
          if (busy) toast.success(`${applied} applies from your next message`);
        },
      },
    );
  };

  const pickModel = (key: string) => {
    const option = options.find((o) => o.key === key);
    if (option === undefined || (current !== null && key === modelKey(current))) return;
    const ref: ModelRef = option.ref;
    apply({ model: ref }, modelShortName(ref, listed));
  };

  const pickThinking = (value: string) => {
    const parsed = ThinkingLevelSchema.safeParse(value);
    const level = parsed.success ? parsed.data : null;
    if (level === thinking) return;
    apply(
      { thinkingLevel: level },
      `Thinking ${level === null ? "default" : THINKING_LABEL[level]}`,
    );
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          aria-label={`Model: ${name}. Change model`}
          aria-busy={patch.isPending || undefined}
          title={NEXT_MESSAGES_NOTE}
          className="h-9 max-w-48 min-w-0 shrink-0 gap-1 px-1.5 text-sm font-medium text-muted-foreground pointer-coarse:h-10"
        >
          {patch.isPending ? <Spinner aria-hidden /> : <CpuIcon aria-hidden />}
          <span className="sr-only truncate @sm:not-sr-only">{name}</span>
          <ChevronDownIcon aria-hidden className="hidden opacity-60 @sm:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        className="w-[min(18rem,calc(100vw-1rem))]"
      >
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current === null ? "" : modelKey(current)}
          onValueChange={pickModel}
        >
          {options.map((option, index) => (
            <Fragment key={option.key}>
              {providers.size > 1 && options[index - 1]?.provider !== option.provider ? (
                <DropdownMenuLabel className="pt-2 font-normal capitalize">
                  {option.provider}
                </DropdownMenuLabel>
              ) : null}
              <DropdownMenuRadioItem value={option.key} className={ITEM_CLASS}>
                <span className="truncate">{option.label}</span>
              </DropdownMenuRadioItem>
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
        {models.isPending ? (
          <DropdownMenuItem disabled className={ITEM_CLASS}>
            <Spinner aria-hidden />
            Loading models…
          </DropdownMenuItem>
        ) : null}
        {models.isError ? (
          <DropdownMenuItem
            className={ITEM_CLASS}
            onSelect={(event) => {
              event.preventDefault();
              void models.refetch();
            }}
          >
            Couldn't load the model list. Retry
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Thinking</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={thinking ?? MODEL_DEFAULT} onValueChange={pickThinking}>
          <DropdownMenuRadioItem value={MODEL_DEFAULT} className={ITEM_CLASS}>
            Model default
          </DropdownMenuRadioItem>
          {ThinkingLevelSchema.options.map((level) => (
            <DropdownMenuRadioItem key={level} value={level} className={ITEM_CLASS}>
              {THINKING_LABEL[level]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">
          {busy ? RUNNING_NOTE : NEXT_MESSAGES_NOTE}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
