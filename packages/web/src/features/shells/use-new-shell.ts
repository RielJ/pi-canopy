import { PaneContext } from "@/features/panes/pane";
import { useNavigate } from "@tanstack/react-router";
import { use } from "react";
import { useCreateShell } from "./queries";

/**
 * Makes a shell and shows it: beside the pane the caller is in, else as the page. `threadId` puts it
 * in the folder that session or agent works in; without one it opens in the project folder (SH-1).
 */
export function useNewShell(projectId: string): (threadId?: string) => void {
  const navigate = useNavigate();
  const pane = use(PaneContext);
  const create = useCreateShell(projectId);
  return (threadId) => {
    if (create.isPending) return;
    create.mutate(
      { threadId },
      {
        onSuccess: ({ id }) => {
          if (pane?.showShell !== undefined) return pane.showShell(id);
          void navigate({
            to: "/p/$projectId/terminal/shell/$shellId",
            params: { projectId, shellId: id },
          });
        },
      },
    );
  };
}
