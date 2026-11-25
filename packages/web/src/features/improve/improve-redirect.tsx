import { Navigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useRoots } from "@/features/threads/queries";

/**
 * FR-I2: the Improve root never shows in the Graph, so its graph URLs go to Improve. A thread
 * under it opens its Improve chat; the root itself opens the Improve page. Any other root renders
 * `children`, also while the roots load (the nav already holds that query).
 */
export function ImproveRedirect({
  rootId,
  threadId,
  children,
}: {
  rootId: string;
  threadId?: string;
  children: ReactNode;
}) {
  const roots = useRoots();
  const isImprove = roots.data?.some((root) => root.id === rootId && root.system === "improve");
  if (isImprove !== true) return children;
  return threadId === undefined ? (
    <Navigate from="/p/$projectId" to="/p/$projectId/improve" replace />
  ) : (
    <Navigate
      from="/p/$projectId"
      to="/p/$projectId/improve/t/$threadId"
      params={{ threadId }}
      replace
    />
  );
}
