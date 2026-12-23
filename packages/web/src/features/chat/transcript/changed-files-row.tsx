import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { ThreadLink } from "@/features/thread-links/thread-link";
import type { ChangedFilesRow as ChangedFiles } from "@pi-canopy/shared/transcript/transcript-rows";
import { useParams } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { NoticeLine } from "./notice-line";

type ChangedFile = ChangedFiles["files"][number];

/** More files than this start folded. */
const MAX_OPEN = 3;

function LandedBy({ node }: { node: NonNullable<ChangedFile["landedBy"]> }) {
  const { rootId } = useParams({ strict: false });
  const graph = useGraphSubscription(rootId);
  const known = useGraphState(graph, (state) => state.nodes.get(node.threadId));
  const number = node.number ?? known?.number;
  const name = number === undefined ? (known?.title ?? node.title ?? "another node") : `#${number}`;
  if (rootId === undefined) return <>{name}</>;
  return (
    <ThreadLink target={{ kind: "route", rootId, threadId: node.threadId }}>{name}</ThreadLink>
  );
}

function Landing({ file }: { file: ChangedFile }) {
  if (file.landedBy === undefined) return null;
  return (
    <>
      {" (landed by "}
      <LandedBy node={file.landedBy} />)
    </>
  );
}

const Path = ({ children }: { children: string }) => (
  <span className="font-mono wrap-anywhere text-foreground">{children}</span>
);

/** Files that changed on the node's branch after it read them (pi-kit NO-4). */
export function ChangedFilesRow({ files }: { files: ChangedFiles["files"] }) {
  const [first] = files;
  if (first !== undefined && files.length === 1) {
    return (
      <NoticeLine icon={RefreshCwIcon}>
        <Path>{first.path}</Path> changed since you read it
        <Landing file={first} />
      </NoticeLine>
    );
  }
  return (
    <details open={files.length <= MAX_OPEN} className="text-xs text-muted-foreground">
      <summary className="mx-auto w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:py-3">
        <RefreshCwIcon aria-hidden className="mr-1.5 inline size-3.5 align-[-0.2em]" />
        {files.length} files changed since you read them
      </summary>
      <ul className="mx-auto mt-1.5 flex w-fit max-w-[85%] min-w-0 flex-col gap-1">
        {files.map((file) => (
          <li key={file.path}>
            <Path>{file.path}</Path>
            <Landing file={file} />
          </li>
        ))}
      </ul>
    </details>
  );
}
