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
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import type { ModelOption as ListedModel } from "@pi-canopy/shared/settings/models";
import { ThinkingLevelSchema, type ThinkingLevel } from "@/features/run-settings/thinking-level";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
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

export const THINKING_LABEL: Record<ThinkingLevel, string> = {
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

/** One pick in the model menu: a model, or a thinking level (null: the model's default). */
export type ModelPick =
  | { readonly kind: "model"; readonly model: ModelRef }
  | { readonly kind: "thinking"; readonly thinkingLevel: ThinkingLevel | null };

/**
 * The model menu without a thread (DR.6): shows `model` (null: the default model, named from the
 * model list) and `thinkingLevel`, and reports each pick that changes them through `onPick`, with
 * a short label for it (`opus-4`, `Thinking High`). The label hides on a narrow composer (an
 * `@container` ancestor), so the composer's right-hand buttons never get pushed out.
 */
export function ModelPicker({
  projectId,
  model,
  thinkingLevel,
  onPick,
  disabled,
  pending = false,
  note,
  open: openProp,
  onOpenChange,
}: {
  /** Whose models to list. Undefined: only the ones every project has. */
  projectId: string | undefined;
  model: ModelRef | null;
  thinkingLevel: ThinkingLevel | null;
  onPick: (pick: ModelPick, label: string) => void;
  disabled?: boolean;
  /** A pick is being saved: a spinner in place of the icon. */
  pending?: boolean;
  /** The line under the menu, also the trigger's tooltip. */
  note: string;
  /** Set with `onOpenChange` when something else opens the menu too. */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  // Cached for minutes and shared with Run settings; names the default model when none is set.
  const models = useModels({ projectId, enabled: true });
  const listed: readonly ListedModel[] = models.data?.models ?? [];

  const shown = model ?? models.data?.defaultModel ?? null;
  const name = shown === null ? "Default model" : modelShortName(shown, listed);
  const options = modelOptions(model, listed);
  const providers = new Set(options.map((option) => option.provider));

  const pickModel = (key: string) => {
    const option = options.find((o) => o.key === key);
    if (option === undefined || (model !== null && key === modelKey(model))) return;
    onPick({ kind: "model", model: option.ref }, modelShortName(option.ref, listed));
  };

  const pickThinking = (value: string) => {
    const parsed = ThinkingLevelSchema.safeParse(value);
    const level = parsed.success ? parsed.data : null;
    if (level === thinkingLevel) return;
    onPick(
      { kind: "thinking", thinkingLevel: level },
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
          aria-busy={pending || undefined}
          title={note}
          className="h-9 max-w-48 min-w-0 shrink-0 gap-1 px-1.5 text-sm font-medium text-muted-foreground pointer-coarse:h-10"
        >
          {pending ? <Spinner aria-hidden /> : <CpuIcon aria-hidden />}
          {/* `not-sr-only` resets white-space, so the name truncates on an inner span. */}
          <span className="sr-only min-w-0 @sm:not-sr-only">
            <span className="block truncate">{name}</span>
          </span>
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
          value={model === null ? "" : modelKey(model)}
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
        {/* The server lists only providers pi has credentials for, so none means no login. */}
        {models.isSuccess && models.data.models.length === 0 ? (
          <NotLoggedIn onRetry={() => void models.refetch()} />
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Thinking</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={thinkingLevel ?? MODEL_DEFAULT} onValueChange={pickThinking}>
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
        <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">{note}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The model menu's note when pi has no provider login, with a Retry for after `pi auth login`. */
function NotLoggedIn({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <p className="px-1.5 py-1 text-xs text-pretty text-destructive" role="status">
        pi is not logged in to any model provider. Run <code>pi auth login &lt;provider&gt;</code>{" "}
        on the machine running pi-canopy.
      </p>
      <DropdownMenuItem
        className={ITEM_CLASS}
        onSelect={(event) => {
          event.preventDefault();
          onRetry();
        }}
      >
        Retry
      </DropdownMenuItem>
    </>
  );
}

/**
 * The composer's model chip (DR.6): the thread's model, changeable per step of the conversation.
 * A pick PATCHes the thread's run settings at once; the server writes `settings.model` into the
 * agent on every send, so the next message runs on it and earlier replies keep theirs.
 */
export function ModelChip({
  projectId,
  thread,
  disabled,
  running,
  open,
  onOpenChange,
}: {
  /** The project the thread belongs to, when the page knows it. */
  projectId?: string | undefined;
  thread: ThreadFacts;
  disabled?: boolean;
  /** A turn is running now. Pass the composer's live run state; default: from `thread.status`. */
  running?: boolean;
  /** Set with `onOpenChange` when something else opens the menu too. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const patch = usePatchRunSettings(thread.id);
  const requestId = useRequestId();
  const busy = running ?? hasRunningTurn(thread.status);

  const onPick = (pick: ModelPick, applied: string) => {
    if (patch.isPending) return;
    const settings: RunSettingsBody["settings"] =
      pick.kind === "model" ? { model: pick.model } : { thinkingLevel: pick.thinkingLevel };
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

  return (
    <ModelPicker
      projectId={projectId}
      model={thread.settings.model}
      thinkingLevel={ThinkingLevelSchema.safeParse(thread.settings.thinkingLevel).data ?? null}
      onPick={onPick}
      disabled={disabled}
      pending={patch.isPending}
      note={busy ? RUNNING_NOTE : NEXT_MESSAGES_NOTE}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
