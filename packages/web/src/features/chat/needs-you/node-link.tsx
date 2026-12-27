import type { NeedsYouNode } from "@pi-canopy/shared/needs-you/needs-you";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Opens the asking node, where its stepper or its own dock shows the ask (NY-5). */
export function NodeLink({ node, children }: { node: NeedsYouNode; children: ReactNode }) {
  return (
    <Link
      from="/p/$projectId/r/$rootId/t/$threadId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={(current) => ({ ...current, threadId: node.threadId })}
      className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-sm text-xs font-medium underline-offset-3 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
    >
      {children}
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </Link>
  );
}
