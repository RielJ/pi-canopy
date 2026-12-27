import { Button } from "@/components/ui/button";
import { useFolderFacts } from "@/features/projects/fs-browser-queries";
import { LocateProjectButton } from "@/features/projects/locate-project-dialog";
import { SessionRowView, ShellRowView } from "@/features/sessions/session-list";
import { type FoldChoices, sessionGroups } from "@/features/sessions/session-rows";
import { useTrackerBadgeCount } from "@/features/tracker/tracker-badge";
import { relativeDate } from "@/features/tracker/card/relative-date";
import { CanopyIcon, SeedIcon } from "@/lib/icons/canopy-icons";
import { Link } from "@tanstack/react-router";
import { SquareTerminalIcon } from "lucide-react";
import { type ComponentType, useMemo, useState } from "react";
import { type HomeProject, openCounts, plural, shortPath } from "./home-rows";
import { FolderFactList, PreviewFrame } from "./preview-parts";
import { ProjectDrawing } from "./project-drawing";

/** Sessions and shells listed before "n more". */
const MAX_GROUPS = 6;

export function ProjectPreview({
  item,
  now,
  home,
}: {
  item: HomeProject;
  now: number;
  home: string | undefined;
}) {
  const { project, threads, shells } = item;
  const params = { projectId: project.id };
  const facts = useFolderFacts(project.pathMissing ? undefined : project.path);
  const [folds, setFolds] = useState<FoldChoices>(new Map());
  const groups = useMemo(
    () => sessionGroups(threads ?? [], { currentId: undefined, folds, shells }),
    [threads, shells, folds],
  );
  const more = groups.length - MAX_GROUPS;

  return (
    <PreviewFrame
      title={project.name}
      place={shortPath(project.path, home)}
      drawing={threads === undefined ? undefined : <ProjectDrawing threads={threads} />}
      actions={
        <>
          {project.pathMissing ? <LocateProjectButton project={project} /> : null}
          <Button asChild variant={project.pathMissing ? "outline" : "default"}>
            <Link to="/p/$projectId" params={params}>
              Open
            </Link>
          </Button>
          {project.pathMissing ? null : (
            <Button asChild variant="outline">
              <Link to="/p/$projectId/terminal/new" params={params}>
                New session
              </Link>
            </Button>
          )}
        </>
      }
    >
      {project.pathMissing ? (
        <p role="alert" className="text-[13px] text-destructive">
          This folder was moved or deleted, or it is no longer a git repository. Its sessions can
          still be read. If it moved, locate it to go on working.
        </p>
      ) : null}
      <Counts item={item} />
      {groups.length === 0 ? null : (
        <ul className="-mx-2 flex flex-col">
          {groups.slice(0, MAX_GROUPS).map((group) => (
            <li key={group.id}>
              <ul>
                {group.rows.map((row) =>
                  row.kind === "shell" ? (
                    <ShellRowView
                      key={row.shell.id}
                      projectId={project.id}
                      row={row}
                      indent={group.indent}
                      isCurrent={false}
                      isShown={false}
                    />
                  ) : (
                    <SessionRowView
                      key={row.thread.id}
                      projectId={project.id}
                      row={row}
                      indent={group.indent}
                      isCurrent={false}
                      isShown={false}
                      time={
                        row.depth === 0 ? relativeDate(row.thread.lastActivityAt, now) : undefined
                      }
                      onFold={(isOpen) =>
                        setFolds((current) => new Map(current).set(row.thread.id, isOpen))
                      }
                    />
                  ),
                )}
              </ul>
            </li>
          ))}
          {more > 0 ? (
            <li className="pt-1 pl-13 text-xs text-muted-foreground">
              <Link
                to="/p/$projectId/terminal"
                params={params}
                className="rounded outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {more} more
              </Link>
            </li>
          ) : null}
        </ul>
      )}
      {facts.data === undefined ? null : <FolderFactList facts={facts.data} now={now} />}
    </PreviewFrame>
  );
}

function Counts({ item }: { item: HomeProject }) {
  const { trees, terminals } = openCounts(item);
  const tasks = useTrackerBadgeCount(item.project.id);
  if (item.threads === undefined) return null;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1">
      {trees === 0 ? null : <Count icon={CanopyIcon} text={plural(trees, "tree")} />}
      <Count icon={SquareTerminalIcon} text={plural(terminals, "terminal")} />
      {tasks === 0 ? null : <Count icon={SeedIcon} text={`${plural(tasks, "task")} ready`} />}
    </p>
  );
}

export function Count({
  icon: Icon,
  text,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  text: string;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
      <Icon aria-hidden className="size-4" />
      {text}
    </span>
  );
}
