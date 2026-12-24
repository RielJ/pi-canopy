import { Badge } from "@/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { errorMessage } from "@/lib/api/errors";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import { CornerLeftUpIcon, FolderGit2Icon, FolderIcon } from "lucide-react";
import { useBrowseFs, useSearchFs } from "./fs-browser-queries";
import {
  filterEntries,
  folderAbove,
  isUnder,
  parentOf,
  pathStatus,
  suggestionSource,
  trimSlash,
  type PathStatus,
} from "./fs-browser-path";

export interface FsSelection {
  /** The typed path without its trailing slash; null until it is absolute. */
  path: string | null;
  status: PathStatus;
  /** `above` is where a search found the folder; empty when the list is one folder's children. */
  suggestions: readonly (FsEntry & { above: string })[];
  /** The folder above the listed one, when it is still under a browse root. */
  up: string | null;
  loading: boolean;
  /** Why the listing failed, in the server's words. */
  error: string | null;
}

/**
 * Everything the path field shows for `query`: suggestions from `browseFs` or `searchFs`, and whether the named
 * folder is a repo, a plain folder, empty or missing (F1 steps 1–2, FR-P10).
 */
export function useFsSelection(query: string): FsSelection {
  const rootsQuery = useBrowseFs(null);
  const roots = (rootsQuery.data?.entries ?? []).map((entry) => entry.path);
  const source = suggestionSource(query, roots);
  const listing = useBrowseFs(source.kind === "dir" ? source.dir : null);
  const search = useSearchFs(source.kind === "search" ? source.text : null);
  const listed = { dir: listing, search, roots: rootsQuery }[source.kind];

  const path = query.startsWith("/") ? trimSlash(query) : null;
  const isRoot = path !== null && roots.includes(path);
  const inside = path !== null && roots.some((root) => isUnder(path, root));
  const siblingsDir = path === null || isRoot || !inside ? null : parentOf(path);
  const siblings = useBrowseFs(siblingsDir, { enabled: path !== null && inside });
  const entry = siblings.data?.entries.find((sibling) => sibling.path === path);
  const children = useBrowseFs(path, { enabled: entry !== undefined && !entry.isGit });

  const status =
    path !== null && rootsQuery.isSuccess && !inside
      ? "unknown"
      : pathStatus({
          path,
          siblings: siblings.isPlaceholderData ? undefined : siblings.data?.entries,
          siblingsFailed: siblings.isError,
          children: children.isPlaceholderData ? undefined : children.data?.entries,
        });
  const failure = listed.error ?? rootsQuery.error;
  return {
    path,
    status,
    suggestions: filterEntries(listed.data?.entries ?? [], source).map((entry) => ({
      ...entry,
      above: source.kind === "search" ? folderAbove(entry.path, roots) : "",
    })),
    up: source.kind === "dir" ? (listing.data?.parent ?? null) : null,
    loading: listed.isFetching,
    error: failure === null ? null : errorMessage(failure),
  };
}

const STATUS_HINT: Record<PathStatus, string | null> = {
  none: "Type a folder name or a path.",
  loading: null,
  git: "Git repository.",
  folder: "Not a git repository. Pick a repository inside it.",
  empty: "Empty folder. You can run git init here.",
  missing: "This folder does not exist. You can create it and run git init.",
  unknown: "Outside the browse roots. The server checks this path when you add it.",
};

const NO_INIT_HINT: Record<PathStatus, string | null> = {
  ...STATUS_HINT,
  empty: "Not a git repository.",
  missing: "This folder does not exist.",
  unknown: "Outside the browse roots. The server checks this path.",
};

/**
 * The path field with autocomplete and the folder list under it. Picking a folder opens it;
 * git repositories carry a badge. A name searches every folder under the browse roots; a path filters
 * the folder it names.
 */
export function FsBrowser({
  query,
  onQueryChange,
  selection,
  initHint = true,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  selection: FsSelection;
  /** False where the caller cannot run git init in an empty or missing folder. */
  initHint?: boolean;
}) {
  const hint = (initHint ? STATUS_HINT : NO_INIT_HINT)[selection.status];
  return (
    <div className="flex flex-col gap-2">
      <Command
        label="Folder path"
        shouldFilter={false}
        className="rounded-lg border bg-transparent p-0"
        loop
      >
        <CommandInput
          placeholder="Folder name or /path"
          value={query}
          onValueChange={onQueryChange}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="font-mono text-base md:text-sm"
        />
        <CommandList aria-label="Folders" className="max-h-64 min-h-24">
          {selection.error === null ? (
            <CommandEmpty className="py-6 text-muted-foreground">
              {selection.loading ? "Loading…" : "No matching folders."}
            </CommandEmpty>
          ) : null}
          <CommandGroup>
            {selection.up === null ? null : (
              <CommandItem
                value={`up:${selection.up}`}
                onSelect={() => onQueryChange(`${trimSlash(selection.up ?? "/")}/`)}
                className="min-h-11 md:min-h-8"
              >
                <CornerLeftUpIcon aria-hidden className="text-muted-foreground" />
                <span className="text-muted-foreground">Up</span>
              </CommandItem>
            )}
            {selection.suggestions.map((entry) => (
              <CommandItem
                key={entry.path}
                value={entry.path}
                onSelect={() => onQueryChange(`${trimSlash(entry.path)}/`)}
                className="min-h-11 md:min-h-8"
              >
                {entry.isGit ? (
                  <FolderGit2Icon aria-hidden className="text-primary" />
                ) : (
                  <FolderIcon aria-hidden className="text-muted-foreground" />
                )}
                {/* flex-1: cmdk's hidden check icon also takes `ml-auto`, which split the row. */}
                <span className="min-w-0 flex-1 truncate">
                  {entry.name}
                  {entry.above === "" ? null : (
                    <span className="ml-2 text-xs text-muted-foreground">{entry.above}</span>
                  )}
                </span>
                {entry.isGit ? <Badge variant="secondary">git</Badge> : null}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
      {selection.error === null ? (
        <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
          {hint}
        </p>
      ) : (
        <p role="alert" className="text-sm text-destructive">
          {selection.error}
        </p>
      )}
    </div>
  );
}
