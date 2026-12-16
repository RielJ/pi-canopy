import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCreateRoot } from "@/features/chat-list/queries";
import { useActiveProject } from "@/features/projects/active-project";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { BranchPicker } from "@/features/threads/new-thread/branch-picker";
import {
  NewThreadComposer,
  type NewThreadSubmission,
} from "@/features/threads/new-thread/new-thread-composer";
import { StartTaskForm } from "@/features/tracker/compose/start-task-dialog";
import { TaskPicker } from "@/features/tracker/compose/task-picker";
import { errorMessage } from "@/lib/api/errors";
import type { RootTaskRequest } from "@pi-canopy/shared/contract/tree/tree-requests";
import type { CreateTreeResponse } from "@pi-canopy/shared/contract/tree/tree-routes";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { ArrowLeftIcon, SparklesIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

type NewTaskKind = Extract<RootTaskRequest, { from: "new" }>["kind"];

const TASK_KIND_OPTIONS = [
  { value: "auto", label: "Auto", icon: SparklesIcon },
  { value: "bug", label: KIND_LABELS.bug, icon: KIND_ICONS.bug },
  { value: "question", label: KIND_LABELS.question, icon: KIND_ICONS.question },
  { value: "feature", label: KIND_LABELS.feature, icon: KIND_ICONS.feature },
] as const satisfies readonly { value: NewTaskKind; label: string; icon: unknown }[];

const NewTaskKindSchema = z.enum(["auto", "bug", "question", "feature"]);
const TabSchema = z.enum(["new", "tracker"]);
type Tab = z.infer<typeof TabSchema>;

/**
 * The graph's Plant a root (FR-G1): two tabs. **New task** is the shared composer plus a Task type
 * control; the root's first turn finds or files a task of that kind. **From Seeds** picks a Ready
 * or Waiting task, then Start's composer with the task chip (FR-R9). Either hands the new root to
 * `onCreated`. New chat on the Chats page keeps its composer-only dialog.
 */
export function NewRootDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (root: CreateTreeResponse) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Plant a root</DialogTitle>
          <DialogDescription className="sr-only">
            Start a root on a new task, or on a task from Seeds.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a closed dialog forgets the drafts, the pick and the error. */}
        {open ? <NewRootTabs onDone={() => onOpenChange(false)} onCreated={onCreated} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function NewRootTabs({
  onDone,
  onCreated,
}: {
  onDone: () => void;
  onCreated: (root: CreateTreeResponse) => void;
}) {
  const { projectId } = useActiveProject();
  const [tab, setTab] = useState<Tab>("new");
  const [picked, setPicked] = useState<TaskRow | null>(null);
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        const parsed = TabSchema.safeParse(next);
        if (parsed.success) setTab(parsed.data);
      }}
      className="min-w-0 gap-3"
    >
      <TabsList className="w-full pointer-coarse:h-10">
        <TabsTrigger value="new">New task</TabsTrigger>
        <TabsTrigger value="tracker">From Seeds</TabsTrigger>
      </TabsList>
      <TabsContent value="new" className="min-w-0">
        <NewRootForm onDone={onDone} onCreated={onCreated} />
      </TabsContent>
      <TabsContent value="tracker" className="min-w-0">
        {picked === null ? (
          <TaskPicker projectId={projectId} onPick={setPicked} />
        ) : (
          <div className="flex min-w-0 flex-col gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-start text-muted-foreground pointer-coarse:h-10"
              onClick={() => setPicked(null)}
            >
              <ArrowLeftIcon data-icon="inline-start" />
              All tasks
            </Button>
            <StartTaskForm key={picked.id} task={picked} onDone={onDone} onCreated={onCreated} />
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}

/** The composer with a Task type control. A first message is required: the task comes from it. */
function NewRootForm({
  onDone,
  onCreated,
}: {
  onDone: () => void;
  onCreated: (root: CreateTreeResponse) => void;
}) {
  const { projectId, project } = useActiveProject();
  const createRoot = useCreateRoot();
  const [baseBranch, setBaseBranch] = useState<string | null>(null);
  const [kind, setKind] = useState<NewTaskKind>("auto");
  const kindLabelId = useId();

  const submit = async ({ requestId, text, images, settings }: NewThreadSubmission) => {
    if (project === undefined) return;
    try {
      const created = await createRoot.mutateAsync({
        requestId,
        projectId,
        repoPath: project.path,
        message: text,
        task: { from: "new", kind },
        ...(images.length === 0 ? {} : { images: [...images] }),
        ...(settings === undefined ? {} : { settings }),
        ...(baseBranch === null ? {} : { baseBranch }),
      });
      onDone();
      toast.success(`Started “${created.tree.title}”`);
      onCreated(created);
    } catch {
      // The composer shows `createRoot.error`.
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span id={kindLabelId} className="section-label">
          Task type
        </span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          aria-labelledby={kindLabelId}
          value={kind}
          // Clicking the selected segment again yields "": keep the current kind.
          onValueChange={(next) => {
            const parsed = NewTaskKindSchema.safeParse(next);
            if (parsed.success) setKind(parsed.data);
          }}
        >
          {TASK_KIND_OPTIONS.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem
              key={value}
              value={value}
              className="select-none pointer-coarse:h-10 pointer-coarse:px-3"
            >
              <Icon aria-hidden />
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <NewThreadComposer
        projectId={projectId}
        label="Plant a root"
        textboxLabel="First message"
        placeholder="What should this root work on?"
        hint={
          kind === "auto"
            ? "Send starts the root in Discuss. It finds a matching task or files one."
            : `Send starts the root in Discuss. It finds a matching ${KIND_LABELS[kind].toLowerCase()} or files one.`
        }
        // The project record names the repo; until it loads there is nothing to send to.
        pending={createRoot.isPending || project === undefined}
        error={createRoot.isError ? errorMessage(createRoot.error) : undefined}
        leading={<BranchPicker projectId={projectId} value={baseBranch} onChange={setBaseBranch} />}
        requestKey={{ baseBranch, kind }}
        onSubmit={(submission) => void submit(submission)}
      />
    </div>
  );
}
