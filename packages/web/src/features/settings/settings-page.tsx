import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useState } from "react";
import { DangerZone } from "./danger-zone";
import { GlobalSettingsTab } from "./global-settings-tab";
import { ProjectSettingsTab } from "./project-settings-tab";
import { useProjects } from "./queries";

export interface SettingsPageProps {
  projectId: string;
  tab: "project" | "global";
  /** `config` opens the tab with its raw JSON editor focused (FR-U3 "Project config"). */
  section?: "config";
  /** After Remove: the project to show next, or null when none is left (FR-P6). */
  onRemoved?: (nextProjectId: string | null) => void;
}

type SettingsTab = SettingsPageProps["tab"];

/** `/p/:id/settings` (FR-U3): Project and Global tabs. */
export function SettingsPage({ projectId, tab, section, onRemoved }: SettingsPageProps) {
  const [active, setActive] = useState<SettingsTab>(tab);
  const projects = useProjects();
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] md:pt-6">
      {/* The top bar already shows "Settings"; this heading is for screen readers only. */}
      <h1 className="sr-only">Settings</h1>
      <Tabs
        value={active}
        onValueChange={(value) => setActive(value === "global" ? "global" : "project")}
        className="gap-2"
      >
        <TabsList className="w-full group-data-[orientation=horizontal]/tabs:h-11 sm:w-fit sm:group-data-[orientation=horizontal]/tabs:h-9">
          <TabsTrigger value="project" className="sm:px-4">
            Project
          </TabsTrigger>
          <TabsTrigger value="global" className="sm:px-4">
            Global
          </TabsTrigger>
        </TabsList>
        <TabsContent value="project">
          <ProjectSettingsTab
            projectId={projectId}
            projectPath={project?.path}
            focusConfig={section === "config" && tab === "project"}
            dangerZone={
              <DangerZone projectId={projectId} onRemoved={(next) => onRemoved?.(next)} />
            }
          />
        </TabsContent>
        <TabsContent value="global">
          <GlobalSettingsTab
            projectId={projectId}
            focusConfig={section === "config" && tab === "global"}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
