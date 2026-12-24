import { openChatRowsQuery, useFreshChatRows } from "@/features/chat-list/queries";
import { useProjects } from "@/features/projects/queries";
import { projectShellsQuery } from "@/features/shells/queries";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { HomeProject } from "./home-rows";

/**
 * Every project with its open sessions and shells, kept current. It fills the caches the project's
 * own pages read, so a project opened from Home shows its sessions at once.
 */
export function useHomeProjects() {
  const projects = useProjects();
  useFreshChatRows();
  const list = projects.data ?? [];
  const threads = useQueries({
    queries: list.map((project) => openChatRowsQuery(project.id)),
    combine: (results) => results.map((result) => result.data?.chats),
  });
  const shells = useQueries({
    queries: list.map((project) => projectShellsQuery(project.id)),
    combine: (results) => results.map((result) => result.data),
  });
  const items = useMemo(
    () =>
      (projects.data ?? []).map((project, index): HomeProject => ({
        project,
        threads: threads[index],
        shells: shells[index],
      })),
    [projects.data, threads, shells],
  );
  return { projects, items };
}
