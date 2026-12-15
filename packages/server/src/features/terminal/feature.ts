/**
 * Terminal tabs (option1-rewrite.md, "Terminal tab"): plain pi sessions in a project's checkout,
 * on the engine's `interactive` host. List it after the engine and projects features.
 */
import type { ServerFeature } from "@/app/feature";
import type { EngineFeature } from "@/features/engine/feature";
import type { ProjectsFeature } from "@/features/projects/feature";
import { late } from "@/lib/late";
import { registerTerminalControlRoutes } from "./terminal-controls-routes";
import { registerTerminalRoutes } from "./terminal-routes";
import { TerminalTabs } from "./terminal-tabs";

export type TerminalFeature = ServerFeature & {
  /** The tabs service; available from this feature's `routes` hook on. */
  tabs(): TerminalTabs;
};

export function createTerminalFeature({
  engine,
  projects,
}: {
  engine: Pick<EngineFeature, "name" | "store" | "router" | "cards" | "hosts" | "denyLists">;
  projects: Pick<ProjectsFeature, "name" | "service">;
}): TerminalFeature {
  const tabs = late<TerminalTabs>("terminal tabs");
  return {
    name: "terminal",
    requires: [engine.name, projects.name],
    tabs: tabs.get,
    routes({ api, log }) {
      tabs.set(
        new TerminalTabs({
          store: engine.store(),
          router: engine.router(),
          cards: engine.cards(),
          hosts: () => engine.hosts(),
          denyList: () => engine.denyLists().forHost("interactive"),
          projectCwd: (projectId) => {
            const project = projects.service().get(projectId);
            return project === undefined || project.removedAt !== undefined
              ? undefined
              : project.path;
          },
          log,
        }),
      );
      registerTerminalRoutes({ api, tabs: tabs.get });
      registerTerminalControlRoutes({ api, tabs: tabs.get });
    },
  };
}
