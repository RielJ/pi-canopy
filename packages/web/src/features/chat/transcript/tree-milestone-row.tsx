import { Link } from "@tanstack/react-router";
import { NetworkIcon } from "lucide-react";
import { NoticeLine } from "./notice-line";

/**
 * Multi-tree Grow FR-V5: a milestone in the driver chat, one line that links to the tree's HEAD.
 * No buttons: the actions stay on the tree's own HEAD chat.
 */
export function TreeMilestoneRow({
  rootId,
  title,
  text,
}: {
  rootId: string;
  title: string;
  text: string;
}) {
  return (
    <NoticeLine icon={NetworkIcon}>
      {text}{" "}
      <Link
        from="/p/$projectId"
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ rootId, threadId: rootId }}
        className="font-medium text-foreground underline underline-offset-2"
      >
        Open {title || "tree"}
      </Link>
    </NoticeLine>
  );
}
