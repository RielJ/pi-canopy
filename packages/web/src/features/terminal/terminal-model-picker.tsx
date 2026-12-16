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
import { THINKING_LABEL } from "@/features/run-settings/model-chip";
import { useModels } from "@/features/run-settings/queries";
import { modelKey, modelShortName } from "@/features/run-settings/run-settings";
import { errorMessage } from "@/lib/api/errors";
import { ThinkingLevelSchema } from "@/features/run-settings/thinking-level";
import type { ModelOption } from "@pi-canopy/shared/contract/settings/models";
import type { TerminalTab } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { ChevronDownIcon, CpuIcon } from "lucide-react";
import { Fragment } from "react";
import { toast } from "sonner";
import { useSetTerminalModel, useSetTerminalThinking } from "./queries";

/** Touch targets: menu rows grow to 40 px on a coarse pointer. */
const ITEM_CLASS = "pointer-coarse:min-h-10";

/**
 * The tab's model and thinking level, as a chip in the composer toolbar like a thread's model
 * chip. The list comes from the tab's harness (`listModels`) when the menu opens; the thinking
 * levels follow the tab's model. `/model` opens it through `open`.
 */
export function TerminalModelPicker({
  projectId,
  tab,
  open,
  onOpenChange,
}: {
  projectId: string;
  tab: TerminalTab;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const models = useModels({ harness: tab.harness, enabled: open });
  const setModel = useSetTerminalModel(projectId, tab.id);
  const setThinking = useSetTerminalThinking(projectId, tab.id);
  const pending = setModel.isPending || setThinking.isPending;
  const listed = models.data?.models ?? [];
  const current = tab.model;
  const name = current === undefined ? "Default model" : modelShortName(current, []);
  const currentInfo =
    current === undefined
      ? undefined
      : listed.find((model) => model.provider === current.provider && model.id === current.id);
  const levels = currentInfo?.thinkingLevels ?? [];
  const providers = new Set(listed.map((model) => model.provider));

  const pickModel = (key: string) => {
    const model = listed.find((candidate) => modelKey(candidate) === key);
    if (model === undefined || (current !== undefined && key === modelKey(current))) return;
    setModel.mutate(
      { provider: model.provider, id: model.id },
      { onError: (error) => toast.error(`Couldn't switch model: ${errorMessage(error)}`) },
    );
  };
  const pickThinking = (value: string) => {
    if (value === tab.thinking || !levels.includes(value)) return;
    setThinking.mutate(value, {
      onError: (error) => toast.error(`Couldn't set thinking: ${errorMessage(error)}`),
    });
  };

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={`Model: ${name}. Change model`}
          aria-busy={pending || undefined}
          title={tab.thinking === undefined ? name : `${name} · thinking ${tab.thinking}`}
          className="h-9 max-w-48 min-w-0 shrink-0 gap-1 px-1.5 text-sm font-medium text-muted-foreground pointer-coarse:h-10"
        >
          {pending ? <Spinner aria-hidden /> : <CpuIcon aria-hidden />}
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
        className="max-h-[min(28rem,70dvh)] w-[min(18rem,calc(100vw-1rem))]"
      >
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current === undefined ? "" : modelKey(current)}
          onValueChange={pickModel}
        >
          {listed.map((model, index) => (
            <Fragment key={modelKey(model)}>
              {providers.size > 1 && listed[index - 1]?.provider !== model.provider ? (
                <DropdownMenuLabel className="pt-2 font-normal capitalize">
                  {model.provider}
                </DropdownMenuLabel>
              ) : null}
              <DropdownMenuRadioItem value={modelKey(model)} className={ITEM_CLASS}>
                <span className="truncate">{modelLabel(model)}</span>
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
        {models.isSuccess && listed.length === 0 ? (
          <p className="px-1.5 py-1 text-xs text-pretty text-destructive" role="status">
            pi is not logged in to any model provider. Run <code>pi auth login</code> on the machine
            running pi-canopy.
          </p>
        ) : null}
        {levels.length > 1 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Thinking</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={tab.thinking ?? ""} onValueChange={pickThinking}>
              {levels.map((level) => (
                <DropdownMenuRadioItem key={level} value={level} className={ITEM_CLASS}>
                  {thinkingLabel(level)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function modelLabel(model: ModelOption): string {
  return model.name === "" ? model.id : model.name;
}

/** The harness names its own levels; ones canopy knows get a nicer label. */
function thinkingLabel(level: string): string {
  const known = ThinkingLevelSchema.safeParse(level);
  return known.success ? THINKING_LABEL[known.data] : level;
}
