import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/count-badge";
import { ResponsivePanel, usePanelState } from "@/components/ui/responsive-panel";
import { useNow } from "@/features/chat-list/use-now";
import { readLastProjectId } from "@/features/projects/active-project";
import { useFsSelection } from "@/features/projects/fs-browser";
import { parentOf, trimSlash } from "@/features/projects/fs-browser-path";
import { useFolderFacts, useRecentRepos } from "@/features/projects/fs-browser-queries";
import { nextRowHash } from "@/features/next/next-rows";
import { useNextRows } from "@/features/sync/sync-provider";
import { StatusGlyph } from "@/features/threads/status-chip";
import { relativeDate } from "@/features/tracker/card/relative-date";
import { errorMessage } from "@/lib/api/errors";
import { CanopyIcon } from "@/lib/icons/canopy-icons";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import { FolderIcon, SearchIcon, SquareTerminalIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { FolderPreview, useAddFolder } from "./folder-preview";
import {
  homeSections,
  lastActiveAt,
  openCounts,
  plural,
  shortPath,
  type HomeRow,
} from "./home-rows";
import { Count, ProjectPreview } from "./project-preview";
import { useHomeProjects } from "./use-home-projects";
import { WaitingPreview } from "./waiting-preview";

/**
 * `/`: the sessions that wait for you and your projects on the left, what the highlighted one holds
 * on the right. The one search field finds projects, and folders on disk that are not projects yet.
 */
export function HomePage() {
  const { projects, items } = useHomeProjects();
  const next = useNextRows();
  const now = useNow();
  const navigate = useNavigate();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  const adding = useAddFolder();
  const folderPanel = usePanelState();

  const isFirstRun = projects.data?.length === 0;
  const recent = useRecentRepos({ enabled: isFirstRun });
  const typed = query.trim() !== "";
  const search = useFsSelection(query);
  const home = useFolderFacts(items[0]?.project.path ?? recent.data?.[0]?.path).data?.home;

  const sections =
    isFirstRun && !typed
      ? [
          {
            label: "Git repos you changed lately",
            rows: (recent.data ?? []).map((entry): HomeRow => ({
              kind: "folder",
              key: `folder:${entry.path}`,
              entry,
            })),
          },
        ].filter((section) => section.rows.length > 0)
      : homeSections({ text: query, projects: items, next, folders: search.suggestions });
  const rows = sections.flatMap((section) => section.rows);
  const lastKey = `project:${readLastProjectId() ?? ""}`;
  // Nothing picked, or it left the list: the project you were in last, else the first row.
  const current =
    rows.find((row) => row.key === picked) ??
    (typed ? undefined : rows.find((row) => row.key === lastKey)) ??
    rows[0];

  const changeQuery = (text: string) => {
    folderPanel.setOpen(false);
    setQuery(text);
    setPicked(undefined);
  };

  const openRow = (row: HomeRow) => {
    switch (row.kind) {
      case "project":
        void navigate({ to: "/p/$projectId", params: { projectId: row.item.project.id } });
        return;
      case "waiting":
        void navigate({
          to: "/p/$projectId/r/$rootId/t/$threadId",
          params: {
            projectId: row.project.id,
            rootId: row.next.rootId,
            threadId: row.next.threadId,
          },
          hash: nextRowHash(row.next),
        });
        return;
      case "folder":
        if (row.entry.isGit) void adding.add(row.entry, "setup");
        else lookInside(row);
    }
  };
  const newSession = (row: HomeRow) => {
    if (row.kind === "folder") {
      if (row.entry.isGit) void adding.add(row.entry, "session");
      return;
    }
    const { id, pathMissing } = row.kind === "project" ? row.item.project : row.project;
    if (pathMissing) return;
    void navigate({ to: "/p/$projectId/terminal/new", params: { projectId: id } });
  };
  const lookInside = (row: Extract<HomeRow, { kind: "folder" }>) => {
    changeQuery(`${trimSlash(row.entry.path)}/`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      changeQuery("");
    } else if (event.key === "Enter" && current !== undefined && !adding.isPending) {
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) newSession(current);
      else openRow(current);
    }
  };

  const preview =
    current === undefined ? null : current.kind === "project" ? (
      <ProjectPreview key={current.key} item={current.item} now={now} home={home} />
    ) : current.kind === "waiting" ? (
      <WaitingPreview
        key={current.key}
        next={current.next}
        project={current.project}
        threads={items.find(({ project }) => project.id === current.project.id)?.threads ?? []}
      />
    ) : (
      <FolderPreview
        key={current.key}
        entry={current.entry}
        now={now}
        home={home}
        adding={adding}
        onLookInside={() => lookInside(current)}
      />
    );

  const isLoading = projects.isPending || (typed ? search.loading : isFirstRun && recent.isPending);
  const failure = projects.error ?? (typed ? null : recent.error);

  return (
    <div className="flex flex-1 flex-col md:px-6 md:py-14">
      <h1 className="sr-only">Projects</h1>
      <div className="flex w-full flex-1 flex-col md:mx-auto md:h-[calc(100dvh-10.5rem)] md:max-h-175 md:min-h-100 md:max-w-260 md:flex-none md:overflow-hidden md:rounded-2xl md:border md:bg-card">
        <Command
          label="Find a project or a folder"
          shouldFilter={false}
          disablePointerSelection
          loop
          value={current?.key ?? ""}
          onValueChange={setPicked}
          className="contents"
        >
          <div className="flex h-13 shrink-0 items-center gap-3 border-b px-4.5">
            <SearchIcon aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
            <Command.Input
              // Typing is the first thing to do here. On a phone it would open the keyboard over the list.
              // eslint-disable-next-line jsx-a11y/no-autofocus -- see above.
              autoFocus={!isPhone}
              value={query}
              onValueChange={changeQuery}
              onKeyDown={onKeyDown}
              placeholder={isFirstRun ? "Find a folder" : "Find a project or a folder"}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="flex min-h-0 flex-1">
            <Command.List
              label={isFirstRun ? "Folders" : "Projects and folders"}
              // Below md the page scrolls; a scroll container here would keep the swipe from it.
              className="min-h-0 w-full p-2 md:w-[46%] md:max-w-120 md:shrink-0 md:overflow-y-auto md:overscroll-contain md:border-r"
            >
              {sections.map((section) => (
                <Command.Group
                  key={section.label}
                  heading={section.label}
                  className="pb-3 **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground"
                >
                  {section.rows.map((row) => (
                    <Command.Item
                      key={row.key}
                      value={row.key}
                      onSelect={() => {
                        setPicked(row.key);
                        if (!isPhone) return;
                        if (hasSheet(row)) folderPanel.setOpen(true);
                        else openRow(row);
                      }}
                      onDoubleClick={() => openRow(row)}
                      className="group/row flex min-h-14 cursor-pointer items-center gap-3 rounded-lg px-3 outline-none select-none md:data-[selected=true]:bg-primary/12"
                    >
                      <RowContent row={row} now={now} home={home} />
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
              {failure !== null ? (
                <div role="alert" className="flex flex-col items-start gap-2 p-3 text-sm">
                  <p className="text-destructive">{errorMessage(failure)}</p>
                  <Button size="sm" variant="outline" onClick={() => void projects.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : rows.length === 0 ? (
                <p role="status" className="p-3 text-sm text-muted-foreground">
                  {isLoading
                    ? "Loading…"
                    : typed
                      ? (search.error ?? `Nothing matches "${query.trim()}".`)
                      : "No git repositories found. Type a folder name or a path."}
                </p>
              ) : null}
            </Command.List>
            {isPhone ? null : (
              // The list handles Enter and the arrows for everything inside it. The preview's
              // buttons, answer box and dialogs keep their own keys.
              <div
                role="presentation"
                className="flex min-w-0 flex-1"
                onKeyDown={(event) => event.stopPropagation()}
              >
                {preview}
              </div>
            )}
          </div>
        </Command>
        <KeyHints row={current} canClear={typed} />
      </div>
      {isPhone && current?.kind === "folder" ? (
        <ResponsivePanel panel={folderPanel} title="Add project" description={current.entry.path}>
          {preview}
        </ResponsivePanel>
      ) : isPhone && current?.kind === "project" ? (
        <ResponsivePanel
          panel={folderPanel}
          title={current.item.project.pathMissing ? "Folder not found" : "Project"}
          description={current.item.project.path}
        >
          {preview}
        </ResponsivePanel>
      ) : null}
    </div>
  );
}

/** On a phone these rows open their preview in a sheet; the others open their page. */
function hasSheet(row: HomeRow): boolean {
  return row.kind === "folder" || (row.kind === "project" && row.item.project.pathMissing);
}

function RowContent({ row, now, home }: { row: HomeRow; now: number; home: string | undefined }) {
  switch (row.kind) {
    case "waiting":
      return (
        <RowLayout
          icon={
            <span className="text-status-attention">
              <StatusGlyph tone="attention" />
            </span>
          }
          title={row.next.title}
          meta={[row.project.name, row.next.meta].filter((part) => part !== "").join(" · ")}
          trail={
            <span className="text-xs text-muted-foreground tabular-nums">
              {relativeDate(row.next.lastActivityAt, now)}
            </span>
          }
        />
      );
    case "project": {
      const { project, threads } = row.item;
      const { trees, terminals } = openCounts(row.item);
      const time = relativeDate(lastActiveAt(row.item), now);
      return (
        <RowLayout
          icon={
            <FolderIcon
              aria-hidden
              className="size-4 group-data-[selected=true]/row:md:text-primary"
            />
          }
          title={project.name}
          isMuted={project.pathMissing}
          meta={
            project.pathMissing
              ? "Folder not found"
              : [project.branch, time].filter((part) => part !== null).join(" · ")
          }
          trail={
            <>
              {threads === undefined || trees === 0 ? null : (
                <Count icon={CanopyIcon} text={plural(trees, "tree")} />
              )}
              {threads === undefined || terminals === 0 ? null : (
                <Count icon={SquareTerminalIcon} text={plural(terminals, "terminal")} />
              )}
              <CountBadge count={project.needsYou} />
              {project.needsYou > 0 ? (
                <span className="sr-only">{project.needsYou} waiting for you</span>
              ) : null}
            </>
          }
        />
      );
    }
    case "folder":
      return (
        <RowLayout
          icon={
            <FolderIcon
              aria-hidden
              className="size-4 group-data-[selected=true]/row:md:text-primary"
            />
          }
          title={row.entry.name}
          meta={shortPath(parentOf(row.entry.path), home)}
          trail={row.entry.isGit ? <Badge variant="secondary">git</Badge> : null}
        />
      );
  }
}

function RowLayout({
  icon,
  title,
  meta,
  trail,
  isMuted = false,
}: {
  icon: ReactNode;
  title: string;
  meta: string;
  trail: ReactNode;
  isMuted?: boolean;
}) {
  return (
    <>
      <span className="flex w-4 shrink-0 justify-center text-muted-foreground">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-sm font-medium", isMuted && "text-muted-foreground")}>
          {title}
        </span>
        <span dir="auto" className="truncate text-[13px] text-muted-foreground">
          {meta}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-3">{trail}</span>
    </>
  );
}

/** What the keys do for the highlighted row. Not on touch, which has none of them. */
function KeyHints({ row, canClear }: { row: HomeRow | undefined; canClear: boolean }) {
  const enter =
    row === undefined
      ? undefined
      : row.kind === "waiting"
        ? "Open session"
        : row.kind === "project"
          ? "Open"
          : row.entry.isGit
            ? "Add project"
            : "Look inside";
  return (
    <div className="flex h-11 shrink-0 items-center gap-5 border-t px-4.5 text-xs text-muted-foreground max-md:hidden pointer-coarse:hidden">
      <KeyHint keys="↑↓" does="Move" />
      {enter === undefined ? null : <KeyHint keys="↵" does={enter} />}
      {row?.kind === "project" && !row.item.project.pathMissing ? (
        <KeyHint keys="⌘ ↵" does="New session" />
      ) : null}
      {row?.kind === "folder" && row.entry.isGit ? (
        <KeyHint keys="⌘ ↵" does="Add and start a session" />
      ) : null}
      {row?.kind === "waiting" ? <KeyHint keys="⇥" does="Answer here" /> : null}
      {canClear ? <KeyHint keys="esc" does="Clear" /> : null}
    </div>
  );
}

function KeyHint({ keys, does }: { keys: string; does: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="rounded border px-1.5 py-0.5 font-mono text-micro">{keys}</kbd>
      {does}
    </span>
  );
}
