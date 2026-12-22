/**
 * Writes the old server's data into core's store, through core's own store code. One transaction:
 * a throw leaves the store as it was.
 *
 * Each imported record leaves a mark in `request_replays`, so a second run skips it even when the
 * user has since changed or deleted it in core. Skipped records leave no mark, so a run after they
 * are fixed imports them.
 */
import type { HostClass } from "@pi-canopy/shared/settings/pi-panel";
import { GlobalSettingsViewSchema } from "@pi-canopy/shared/settings/project-settings";
import { z } from "zod";
import { createSettingsStore } from "@/features/settings/settings-store";
import type { Store } from "@/features/store/store";
import { createTaskStore } from "@/features/tasks/task-store";
import { createRequestReplays } from "@/features/trees/create/request-replays";
import type { OldData, Skipped } from "./read-old-data";

const ROUTE = "import-old-data";
const MarkSchema = z.object({ imported: z.literal(true) });

export type Counts = { imported: number; already: number };

export type WriteResult = {
  readonly projects: Counts & { removed: number; withSettings: number };
  readonly tasks: Counts & { open: number; done: number; dropped: number };
  readonly global: "imported" | "already" | "kept core's" | "none";
  readonly smallModel: "imported" | "already" | "none";
  readonly denyLists: Counts;
  /** Links from imported tasks to old threads. */
  readonly droppedLinks: number;
  /** Blockers of imported tasks that name a task core does not have. Core ignores them. */
  readonly missingBlockers: number;
  readonly skipped: readonly Skipped[];
  /** Old project id to the id core already had for the same folder. */
  readonly projectIds: ReadonlyMap<string, string>;
};

export function writeData({ store, data }: { store: Store; data: OldData }): WriteResult {
  return store.transaction(() => {
    const settings = createSettingsStore({ store, defaultHarness: "pi" });
    const taskStore = createTaskStore({ store });
    const replays = createRequestReplays({ store });
    const isMarked = (requestId: string): boolean =>
      replays.find({ route: ROUTE, requestId, schema: MarkSchema }) !== undefined;
    const mark = (requestId: string): void =>
      replays.save({ route: ROUTE, requestId, response: { imported: true } });

    const skipped: Skipped[] = [];
    const projectIds = new Map<string, string>();
    const projects = { imported: 0, already: 0, removed: 0, withSettings: 0 };
    // Live projects first: a removed one may name the same folder.
    const ordered = [...data.projects].sort(
      (a, b) =>
        Number(a.project.removedAt !== undefined) - Number(b.project.removedAt !== undefined),
    );
    for (const { project, settings: own } of ordered) {
      if (isMarked(`project:${project.id}`) || settings.getProject(project.id) !== undefined) {
        projects.already += 1;
        projectIds.set(project.id, project.id);
        continue;
      }
      const same = settings.projectAt(project.path);
      if (same !== undefined) {
        const reason = `core already has this folder as project ${same.id}; its tasks go there`;
        skipped.push({ what: "project", id: project.id, reason });
        projectIds.set(project.id, same.id);
        continue;
      }
      const { removedAt, ...live } = project;
      settings.insertProject(live);
      // Only a live project takes settings, so a removed one is removed after them.
      if (own !== undefined) {
        settings.putProjectSettings({ id: project.id, settings: own });
        projects.withSettings += 1;
      }
      if (removedAt !== undefined) {
        settings.updateProject({ id: project.id, patch: { removedAt } });
        projects.removed += 1;
      }
      mark(`project:${project.id}`);
      projectIds.set(project.id, project.id);
      projects.imported += 1;
    }

    let global: WriteResult["global"] = "none";
    if (data.global !== undefined) {
      const untouched = JSON.stringify(GlobalSettingsViewSchema.parse({ harness: "pi" }));
      if (isMarked("global-settings")) global = "already";
      else if (JSON.stringify(settings.globalSettings()) !== untouched) global = "kept core's";
      else {
        settings.putGlobalSettings(data.global);
        global = "imported";
      }
      mark("global-settings");
    }

    let smallModel: WriteResult["smallModel"] = "none";
    if (data.smallModel !== undefined) {
      if (isMarked("small-model") || settings.harnessSettings("pi").smallModel !== undefined) {
        smallModel = "already";
      } else {
        settings.putSmallModel({ harness: "pi", smallModel: data.smallModel });
        smallModel = "imported";
      }
      mark("small-model");
    }

    const denyLists = { imported: 0, already: 0 };
    for (const [hostClass, entries] of data.denyLists) {
      const key = `deny-list:${hostClass satisfies HostClass}`;
      if (isMarked(key) || settings.harnessSettings("pi").denyLists[hostClass] !== undefined) {
        denyLists.already += 1;
      } else {
        settings.putDenyList({ harness: "pi", hostClass, entries });
        denyLists.imported += 1;
      }
      mark(key);
    }

    const tasks = { imported: 0, already: 0, open: 0, done: 0, dropped: 0 };
    let droppedLinks = 0;
    const blockers: string[] = [];
    taskStore.write((writer) => {
      for (const { task, droppedLinks: links } of data.tasks) {
        if (isMarked(`task:${task.id}`) || writer.current(task.id) !== undefined) {
          tasks.already += 1;
          continue;
        }
        const projectId = projectIds.get(task.projectId);
        if (projectId === undefined) {
          skipped.push({ what: "task", id: task.id, reason: "its project was not imported" });
          continue;
        }
        if (taskStore.list(projectId).some((each) => each.slug === task.slug)) {
          skipped.push({ what: "task", id: task.id, reason: "core has a task with this slug" });
          continue;
        }
        writer.put({ ...task, projectId });
        mark(`task:${task.id}`);
        tasks.imported += 1;
        tasks[task.closed ?? "open"] += 1;
        droppedLinks += links;
        blockers.push(...task.blockedBy);
      }
    });

    return {
      projects,
      tasks,
      global,
      smallModel,
      denyLists,
      droppedLinks,
      missingBlockers: blockers.filter((id) => taskStore.get(id) === undefined).length,
      skipped,
      projectIds,
    };
  });
}
