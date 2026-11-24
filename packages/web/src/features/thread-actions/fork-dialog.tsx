import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ResponsivePanel } from "@/components/ui/responsive-panel";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useRequestId } from "@/lib/use-request-id";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  BuildExecutionSchema,
  defaultRunSettingsView,
  type BuildExecution,
} from "@pi-canopy/shared/threads/run-settings";
import { ThreadModeSchema, type ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { ChevronRightIcon, PlusIcon, SplitIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { ForkContext, ForkTab } from "./actions-context";
import { titleFrom, useAnnounceBranch } from "./create-branch-dialogs";
import { useFork, useSideQuest, useSplit } from "./queries";

/** Above this, the dialog suggests a side quest: it starts fresh from a short brief (spec §12). */
export const SIDE_QUEST_SUGGESTION_TOKENS = 60_000;

/** A Manual draft's title: the hint's first line, else "Branch n". */
export function manualDraftTitle(hint: string, branchNumber: number): string {
  const title = titleFrom(hint);
  return title === "" ? `Branch ${branchNumber}` : title;
}

/** `84k`-style, like the usage footer. */
function formatTokens(value: number): string {
  if (value < 1000) return String(value);
  if (value < 9950) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(value / 1000)}k`;
}

type Anchor = { readonly entryId: string; readonly text: string };

/**
 * W10.4 Fork conversation: one dialog with a Multi-branch tab (hint, branch execution, Options,
 * Manual draft and Split with AI) and a Side quest tab. A popover over the control that opened it
 * on a wide screen, a bottom sheet on a phone.
 */
export function ForkConversationDialog({
  open,
  onOpenChange,
  returnTo,
  threadId,
  rootId,
  context,
  tab: initialTab,
  anchor,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo: { readonly current: HTMLElement | null };
  threadId: string;
  rootId: string;
  context: ForkContext;
  tab: ForkTab;
  anchor: Anchor | undefined;
}) {
  const [tab, setTab] = useState<ForkTab>(initialTab);
  const close = () => onOpenChange(false);
  return (
    <ResponsivePanel
      panel={{ open, setOpen: onOpenChange, returnTo }}
      title="Fork conversation"
      description="Split this chat into branches, or spin off a side quest from a short brief."
      anchor="trigger"
    >
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === "multiBranch" || value === "sideQuest") setTab(value);
        }}
      >
        <TabsList className="pointer-coarse:h-11">
          <TabsTrigger value="multiBranch" className="px-3">
            Multi-branch
          </TabsTrigger>
          <TabsTrigger value="sideQuest" className="px-3">
            Side quest
          </TabsTrigger>
        </TabsList>
        <TabsContent value="multiBranch" className="pt-2">
          <MultiBranchForm
            threadId={threadId}
            rootId={rootId}
            context={context}
            anchor={anchor}
            onDone={close}
            onUseSideQuest={() => setTab("sideQuest")}
          />
        </TabsContent>
        <TabsContent value="sideQuest" className="pt-2">
          <SideQuestForm threadId={threadId} rootId={rootId} onDone={close} />
        </TabsContent>
      </Tabs>
    </ResponsivePanel>
  );
}

const MODE_LABEL: Record<ThreadMode, string> = { discuss: "Discuss", build: "Build" };

function MultiBranchForm({
  threadId,
  rootId,
  context,
  anchor,
  onDone,
  onUseSideQuest,
}: {
  threadId: string;
  rootId: string;
  context: ForkContext;
  anchor: Anchor | undefined;
  onDone: () => void;
  onUseSideQuest: () => void;
}) {
  const parentMode = context.thread?.mode ?? "discuss";
  const [hint, setHint] = useState("");
  const [execution, setExecution] = useState<BuildExecution>(
    context.thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
  );
  const [fromAnchor, setFromAnchor] = useState(anchor !== undefined);
  // Untouched (undefined): Manual draft takes this chat's mode, the splitter picks per branch.
  const [mode, setMode] = useState<ThreadMode | undefined>(undefined);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const fork = useFork(threadId);
  const split = useSplit(threadId);
  const requestId = useRequestId();
  const announce = useAnnounceBranch(rootId);
  const ids = { hint: useId(), execution: useId(), from: useId(), mode: useId() };

  const anchorEntryId = fromAnchor ? anchor?.entryId : undefined;
  const tokens = context.inheritedTokens(anchorEntryId);
  const heavy = tokens !== undefined && tokens > SIDE_QUEST_SUGGESTION_TOKENS;
  const pending = fork.isPending || split.isPending;

  const manualDraft = async () => {
    const title = manualDraftTitle(hint, context.nextBranchNumber);
    const body = {
      title,
      execution,
      mode: mode ?? parentMode,
      ...(anchorEntryId === undefined ? {} : { anchorEntryId }),
    };
    const created = await fork.mutateAsync({ ...body, requestId: requestId(body) });
    onDone();
    announce(`Forked “${title}”`, created.threadId);
  };

  // The splitter runs in the background; the fork card shows "Splitting…", then the drafts.
  const splitWithAi = async () => {
    const trimmed = hint.trim();
    const body = {
      execution,
      ...(mode === undefined ? {} : { mode }),
      ...(trimmed === "" ? {} : { hint: trimmed }),
      ...(anchorEntryId === undefined ? {} : { anchorEntryId }),
    };
    await split.mutateAsync({ ...body, requestId: requestId({ split: body }) });
    onDone();
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void manualDraft().catch(() => {});
      }}
    >
      <p className="text-sm text-muted-foreground">
        A cheap splitter model breaks the open questions into independent branches you can work
        through recursively. Manual draft forks one branch now.
      </p>
      <Field>
        <FieldLabel htmlFor={ids.hint}>Focus / split hint (optional)</FieldLabel>
        <Textarea
          id={ids.hint}
          rows={4}
          value={hint}
          placeholder="Split the open questions from the last reply into separate threads…"
          onChange={(event) => setHint(event.target.value)}
        />
        <FieldDescription>
          Manual draft takes its title from the first line. Split with AI reads all of it.
        </FieldDescription>
      </Field>

      <Field>
        <SectionLabel id={ids.execution}>Branch execution</SectionLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={ids.execution}
          value={execution}
          onValueChange={(value) => {
            const parsed = BuildExecutionSchema.safeParse(value);
            if (parsed.success) setExecution(parsed.data);
          }}
        >
          <ToggleGroupItem value="queued" className="pointer-coarse:h-11">
            Queued
          </ToggleGroupItem>
          <ToggleGroupItem value="off_queue" className="pointer-coarse:h-11">
            Off-queue
          </ToggleGroupItem>
        </ToggleGroup>
      </Field>

      {heavy ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          This fork inherits about {formatTokens(tokens)} tokens.
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 pointer-coarse:min-h-11"
            onClick={onUseSideQuest}
          >
            Try a side quest instead
          </Button>
        </p>
      ) : null}

      <Collapsible open={optionsOpen} onOpenChange={setOptionsOpen}>
        <CollapsibleTrigger className="group flex min-h-9 items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
          <ChevronRightIcon
            aria-hidden
            className="size-4 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
          Options
        </CollapsibleTrigger>
        <CollapsibleContent>
          <FieldGroup className="gap-4 pt-3">
            {anchor === undefined ? null : (
              <Field>
                <SectionLabel id={ids.from}>Fork from</SectionLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby={ids.from}
                  value={fromAnchor ? "anchor" : "latest"}
                  onValueChange={(value) => {
                    if (value !== "") setFromAnchor(value === "anchor");
                  }}
                >
                  <ToggleGroupItem value="anchor" className="pointer-coarse:h-11">
                    This message
                  </ToggleGroupItem>
                  <ToggleGroupItem value="latest" className="pointer-coarse:h-11">
                    Latest message
                  </ToggleGroupItem>
                </ToggleGroup>
                {fromAnchor ? (
                  <FieldDescription className="line-clamp-2">
                    “{titleFrom(anchor.text)}”
                  </FieldDescription>
                ) : null}
              </Field>
            )}
            <Field>
              <SectionLabel id={ids.mode}>Default mode</SectionLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby={ids.mode}
                value={mode ?? ""}
                onValueChange={(value) => {
                  const parsed = ThreadModeSchema.safeParse(value);
                  setMode(parsed.success ? parsed.data : undefined);
                }}
              >
                <ToggleGroupItem value="discuss" className="pointer-coarse:h-11">
                  Discuss
                </ToggleGroupItem>
                <ToggleGroupItem value="build" className="pointer-coarse:h-11">
                  Build
                </ToggleGroupItem>
              </ToggleGroup>
              {mode === undefined ? (
                <FieldDescription>
                  {`Let the splitter choose. Manual draft uses this chat's mode (${MODE_LABEL[parentMode]}).`}
                </FieldDescription>
              ) : null}
            </Field>
            <p className="text-sm text-muted-foreground">
              {tokens === undefined
                ? "The branch shares this chat's history up to the fork point."
                : `The branch inherits about ${formatTokens(tokens)} tokens of history.`}
            </p>
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="submit" variant="outline" disabled={pending} className="pointer-coarse:h-11">
          {fork.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <PlusIcon data-icon="inline-start" />
          )}
          Manual draft
        </Button>
        <Button
          type="button"
          disabled={pending}
          className="pointer-coarse:h-11"
          onClick={() => void splitWithAi().catch(() => {})}
        >
          {split.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SplitIcon data-icon="inline-start" />
          )}
          Split with AI
        </Button>
      </div>
    </form>
  );
}

const Title = z.string().trim().min(1, "Enter a title.").max(200, "Keep it under 200 characters.");
const SideQuestFormSchema = z.object({ title: Title, instruction: z.string().trim() });

/** W4: a fresh conversation seeded with a brief the parent agent writes. */
function SideQuestForm({
  threadId,
  rootId,
  onDone,
}: {
  threadId: string;
  rootId: string;
  onDone: () => void;
}) {
  const sideQuest = useSideQuest(threadId);
  const requestId = useRequestId();
  const announce = useAnnounceBranch(rootId);
  const ids = { title: useId(), instruction: useId() };
  const form = useForm({
    resolver: zodResolver(SideQuestFormSchema),
    defaultValues: { title: "", instruction: "" },
  });
  const error = form.formState.errors.title;

  const submit = form.handleSubmit(async ({ title, instruction }) => {
    const body = { title, ...(instruction === "" ? {} : { instruction }) };
    const created = await sideQuest.mutateAsync({ ...body, requestId: requestId(body) });
    onDone();
    announce(`Started side quest “${title}”`, created.threadId);
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit().catch(() => {});
      }}
    >
      <p className="text-sm text-muted-foreground">
        This chat's agent writes a short brief, and the side quest starts fresh from it, without the
        history.
      </p>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={ids.title}>Title</FieldLabel>
        <Input
          id={ids.title}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          {...form.register("title")}
        />
        <FieldError errors={[error]} />
      </Field>
      <Field>
        <FieldLabel htmlFor={ids.instruction}>Instruction</FieldLabel>
        <Textarea
          id={ids.instruction}
          rows={3}
          placeholder="Optional: what the brief should focus on"
          {...form.register("instruction")}
        />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={sideQuest.isPending} className="pointer-coarse:h-11">
          {sideQuest.isPending ? <Spinner data-icon="inline-start" /> : null}
          Start side quest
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
