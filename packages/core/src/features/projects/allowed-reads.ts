/** The folders outside its worktrees that a project's agents read without asking ("Always allow"). */
import { isAbsolute, relative, sep } from "node:path";
import {
  MAX_READ_FOLDERS,
  type ProjectSettingsView,
} from "@pi-canopy/shared/settings/project-settings";
import type { SettingsStore } from "@/features/settings/settings-store";
import type { AllowedReads } from "@/features/trees/cards/harness-cards";

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function createAllowedReads({
  settings: settingsOf,
}: {
  /** Asked per call: the store opens after the features are built. */
  settings: () => Pick<SettingsStore, "projectAt" | "projectSettings" | "putProjectSettings">;
}): AllowedReads {
  const ownOf = (repoPath: string): ProjectSettingsView | undefined => {
    const project = settingsOf().projectAt(repoPath);
    return project === undefined ? undefined : settingsOf().projectSettings(project.id);
  };
  const covers: AllowedReads["covers"] = (repoPath, folders) => {
    const allowed = ownOf(repoPath)?.readFolders ?? [];
    return folders.length > 0 && folders.every((path) => allowed.some((dir) => inside(dir, path)));
  };
  return {
    covers,
    allow(repoPath, folders) {
      const settings = settingsOf();
      const project = settings.projectAt(repoPath);
      const own = ownOf(repoPath);
      if (project === undefined || own === undefined) return false;
      const added = [...new Set(folders)].filter((folder) => !covers(repoPath, [folder]));
      // A folder replaces the ones inside it.
      const kept = own.readFolders.filter((path) => !added.some((folder) => inside(folder, path)));
      const readFolders = [...kept, ...added];
      if (readFolders.length > MAX_READ_FOLDERS) return false;
      return (
        settings.putProjectSettings({ id: project.id, settings: { ...own, readFolders } }) !==
        undefined
      );
    },
  };
}
