import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useTasks } from "@/features/tasks/queries";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { errorMessage } from "@/lib/api/errors";
import { matchesTaskQuery } from "@pi-canopy/shared/contract/tasks/task-graph";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { SearchIcon } from "lucide-react";
import { useDeferredValue, useState } from "react";

/** Tasks a new root may start on (FR-G1): open, and held by no thread. */
export function pickableTasks(rows: readonly TaskRow[], q: string): TaskRow[] {
  return rows.filter(
    (row) => (row.state === "ready" || row.state === "waiting") && matchesTaskQuery(row, q),
  );
}

/**
 * A searchable list of the project's Ready and Waiting tasks (FR-G1). Picking one hands it to
 * `onPick`. The list scrolls inside its own box, so on a phone the dialog never scrolls the page.
 */
export function TaskPicker({
  projectId,
  onPick,
}: {
  projectId: string;
  onPick: (task: TaskRow) => void;
}) {
  const tasks = useTasks(projectId);
  const [q, setQ] = useState("");
  const query = useDeferredValue(q);
  const rows = pickableTasks(tasks.data ?? [], query);
  const empty = (tasks.data ?? []).some((row) => row.state === "ready" || row.state === "waiting")
    ? "No tasks match."
    : "No Ready or Waiting tasks. File one in Seeds.";

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search tasks"
          placeholder="Search tasks"
          className="pl-8 text-base sm:text-sm"
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
      </div>
      {tasks.isPending ? (
        <div className="flex h-24 items-center justify-center text-muted-foreground">
          <Spinner />
        </div>
      ) : tasks.isError ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {errorMessage(tasks.error)}
        </p>
      ) : rows.length === 0 ? (
        <p className="px-1 py-6 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul
          aria-label="Ready and Waiting tasks"
          className="-mx-1 max-h-[min(50dvh,22rem)] overflow-y-auto overscroll-contain"
        >
          {rows.map((row) => (
            <PickerRow key={row.id} row={row} onPick={() => onPick(row)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PickerRow({ row, onPick }: { row: TaskRow; onPick: () => void }) {
  const Icon = KIND_ICONS[row.kind];
  const waiting = row.state === "waiting";
  return (
    <li>
      <button
        type="button"
        aria-label={[
          row.title,
          KIND_LABELS[row.kind],
          ...(waiting ? ["Waiting"] : []),
          row.slug,
        ].join(", ")}
        onClick={onPick}
        className="flex min-h-12 w-full min-w-0 items-start gap-3 rounded-lg px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span dir="auto" className="text-sm font-medium text-pretty wrap-anywhere">
            {row.title}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <code className="min-w-0 truncate font-mono">{row.slug}</code>
            {waiting ? <Badge variant="secondary">Waiting</Badge> : null}
          </span>
        </span>
      </button>
    </li>
  );
}
