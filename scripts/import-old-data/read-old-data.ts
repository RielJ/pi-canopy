/**
 * Reads what the old server stored: projects and tasks from `harness.sqlite`, settings from
 * `config.json` and `projects/<id>.json`, deny lists from the old `canopy.sqlite`, and
 * `skills-last-seen.json`. Everything is opened read-only.
 *
 * The old store is pi-durable's: a document has revisions, and each canopy document read here was
 * checkpointed on every write, so its newest revision is the whole value (`base`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { type Project, ProjectSchema } from "@pi-canopy/shared/projects/project";
import { SkillScopeSchema } from "@pi-canopy/shared/installs/skills-extensions";
import {
  type DenyEntry,
  DenyListSchema,
  type HostClass,
} from "@pi-canopy/shared/settings/pi-panel";
import {
  type GlobalSettingsView,
  GlobalSettingsViewSchema,
  type ProjectSettingsView,
  ProjectSettingsViewSchema,
} from "@pi-canopy/shared/settings/project-settings";
import { type Task, TaskIdSchema, TaskSchema } from "@pi-canopy/shared/tasks/task";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { migrateExtensionSwitches } from "@/features/harness/pi/installs/package-id";

export type Skipped = {
  readonly what:
    | "project"
    | "project settings"
    | "global settings"
    | "deny list"
    | "task"
    | "skills";
  readonly id: string;
  /** Names fields, never their values. */
  readonly reason: string;
};

export type OldProject = {
  readonly project: Project;
  /** Absent: no settings file, or a bad one (then it is in `skipped`). */
  readonly settings?: ProjectSettingsView;
};

/** A task without its links to old threads, which are not imported. */
export type OldTask = { readonly task: Task; readonly droppedLinks: number };

const SeenSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  scope: SkillScopeSchema,
});
const LastSeenSchema = z.record(z.string(), z.record(z.string(), SeenSkillSchema));

export type OldData = {
  readonly projects: readonly OldProject[];
  readonly global?: GlobalSettingsView;
  /** `roleModels.small` of `config.json`. */
  readonly smallModel?: ModelRef;
  readonly denyLists: ReadonlyMap<HostClass, readonly DenyEntry[]>;
  /** Each project's tasks in creation order. */
  readonly tasks: readonly OldTask[];
  readonly lastSeen?: z.infer<typeof LastSeenSchema>;
  readonly skipped: readonly Skipped[];
  /** Settings fields core has no place for, by name. */
  readonly unknownFields: readonly string[];
  /** Records that have no place in core. */
  readonly unplaced: {
    readonly plans: number;
    readonly taskReplays: number;
    readonly addRequests: number;
  };
};

const ProjectsDocSchema = z.object({
  projects: z.array(z.unknown()),
  addRequests: z.record(z.string(), z.string()).default({}),
});
const TaskIndexSchema = z.object({
  projects: z.record(z.string(), z.array(TaskIdSchema)),
  replays: z.array(z.unknown()).default([]),
});
/** The thread links of an old task, read before they are dropped. */
const OldTaskSchema = z.looseObject({
  takenBy: ThreadIdSchema.nullable(),
  threads: z.array(ThreadIdSchema),
  filedBy: z.looseObject({ kind: z.string() }),
});
/** Old skill switches were booleans: on meant listed in the catalog. */
const OldSkillsSchema = z.record(
  z.string(),
  z.unknown().transform((mode) => (mode === true ? "auto" : mode === false ? "off" : mode)),
);
const OldSwitchesSchema = z.record(z.string(), z.boolean()).transform(migrateExtensionSwitches);
const OldSettingsSchema = z.looseObject({
  skills: OldSkillsSchema.optional(),
  extensions: OldSwitchesSchema.optional(),
});

/**
 * Opens `file` so that nothing is written, not even beside it. A read-only connection to a WAL
 * database creates missing `-wal` and `-shm` files; `immutable` does not. It also ignores writers,
 * so it is only for a database without a `-wal`, which no server has open.
 */
export function openReadOnly(file: string): DatabaseSync {
  if (!existsSync(file)) throw new Error(`${file} does not exist`);
  const url = pathToFileURL(file);
  if (!existsSync(`${file}-wal`)) url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true, timeout: 5_000 });
}

/**
 * The old server's own keys in `config.json`. Core reads the network keys (`port`, `publicUrl`, …)
 * from the same file, so those need no import.
 */
const ConfigFileSchema = z.looseObject({
  settings: z.unknown(),
  /** `provider/modelId` per size; a model id may hold slashes. */
  roleModels: z.record(z.string(), z.string().regex(/^[^/]+\/.+$/)).default({}),
});
const CONFIG_KEYS_WITHOUT_PLACE = [
  "modelOverrides",
  "compaction",
  "maxConcurrentBuilds",
  "splitterModel",
  "files",
] as const;

/** Field names and issue codes only: zod's messages can quote the value. */
function issuesOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "record"}: ${issue.code}`)
    .join(", ");
}

type DocumentRow = { readonly key: string; readonly content: unknown };

const RowSchema = z.object({
  key_value: z.string(),
  kind: z.string().nullable(),
  version: z.number().nullable(),
  content: z.string().nullable(),
});

/** The live documents of `kind` with their newest value. `content` is undefined when unreadable. */
function documents(db: DatabaseSync, kind: string): DocumentRow[] {
  return db
    .prepare(
      `SELECT d.key_value, r.kind, r.version, r.content FROM documents d
       LEFT JOIN document_revisions r ON r.document_id = d.id
         AND r.seq = (SELECT MAX(seq) FROM document_revisions WHERE document_id = d.id)
       WHERE d.kind = ? AND d.retired_at IS NULL ORDER BY d.id`,
    )
    .all(JSON.stringify(kind))
    .map((raw) => {
      const row = RowSchema.parse(raw);
      const whole = row.kind === "base" && row.version === 1 && row.content !== null;
      const parsed: unknown = whole ? JSON.parse(row.content ?? "null") : undefined;
      return { key: z.string().parse(JSON.parse(row.key_value)), content: parsed };
    });
}

/** A one-per-store document, or undefined when the old server never wrote it. */
function singleton<S extends z.ZodType>(
  db: DatabaseSync,
  kind: string,
  schema: S,
): z.output<S> | undefined {
  const row = documents(db, kind)[0];
  if (row === undefined) return undefined;
  const parsed = schema.safeParse(row.content);
  if (!parsed.success) throw new Error(`${kind} is unreadable (${issuesOf(parsed.error)})`);
  return parsed.data;
}

function idOf(record: unknown, fallback: string): string {
  const parsed = z.looseObject({ id: z.string().min(1) }).safeParse(record);
  return parsed.success ? parsed.data.id : fallback;
}

type FileRead =
  | { readonly kind: "missing" }
  | { readonly kind: "bad" }
  | { readonly kind: "ok"; readonly value: unknown };

function readJson(file: string): FileRead {
  if (!existsSync(file)) return { kind: "missing" };
  try {
    return { kind: "ok", value: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return { kind: "bad" };
  }
}

/** Old settings with core's harness and names, plus the fields core does not know. */
function convertSettings<S extends z.ZodType>({
  old,
  extra,
  schema,
  known,
}: {
  old: unknown;
  extra: Readonly<Record<string, unknown>>;
  schema: S;
  known: readonly string[];
}): { ok: true; settings: z.output<S>; unknown: string[] } | { ok: false; reason: string } {
  const loose = OldSettingsSchema.safeParse(old);
  if (!loose.success) return { ok: false, reason: issuesOf(loose.error) };
  const parsed = schema.safeParse({ ...loose.data, ...extra, harness: "pi" });
  if (!parsed.success) return { ok: false, reason: issuesOf(parsed.error) };
  return {
    ok: true,
    settings: parsed.data,
    unknown: Object.keys(loose.data).filter((key) => !known.includes(key)),
  };
}

const PROJECT_FIELDS = Object.keys(ProjectSettingsViewSchema.options[0].shape);
const GLOBAL_FIELDS = Object.keys(GlobalSettingsViewSchema.options[0].shape);

/** Deny lists the user edited. Only the last old releases stored them, in their own canopy.sqlite. */
function readDenyLists(file: string, skipped: Skipped[]): Map<HostClass, readonly DenyEntry[]> {
  const lists = new Map<HostClass, readonly DenyEntry[]>();
  if (!existsSync(file)) return lists;
  const db = openReadOnly(file);
  try {
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'deny_lists'").get();
    if (has === undefined) return lists;
    for (const hostClass of ["interactive", "tree"] as const) {
      const text = db
        .prepare("SELECT entries FROM deny_lists WHERE host_class = ?")
        .get(hostClass)?.["entries"];
      if (typeof text !== "string") continue;
      const parsed = DenyListSchema.safeParse(JSON.parse(text));
      if (parsed.success) lists.set(hostClass, parsed.data);
      else skipped.push({ what: "deny list", id: hostClass, reason: issuesOf(parsed.error) });
    }
    return lists;
  } finally {
    db.close();
  }
}

export function readOldData({
  dataDir,
  configDir,
}: {
  dataDir: string;
  configDir: string;
}): OldData {
  const skipped: Skipped[] = [];
  const unknownFields = new Set<string>();
  const projects: OldProject[] = [];
  const tasks: OldTask[] = [];

  const db = openReadOnly(join(dataDir, "harness.sqlite"));
  let unplaced: OldData["unplaced"];
  try {
    // One read transaction: the old server may be writing.
    db.exec("BEGIN");
    const registry = singleton(db, "canopy.projects", ProjectsDocSchema);
    const index = singleton(db, "canopy.taskIndex", TaskIndexSchema);

    for (const [at, record] of (registry?.projects ?? []).entries()) {
      const id = idOf(record, `#${at + 1}`);
      const parsed = ProjectSchema.safeParse(record);
      if (!parsed.success) {
        skipped.push({ what: "project", id, reason: issuesOf(parsed.error) });
        continue;
      }
      const project = parsed.data;
      const file = readJson(join(configDir, "projects", `${id}.json`));
      if (file.kind === "missing") {
        projects.push({ project });
        continue;
      }
      // The record's name and branch win over the file's, as in the old server.
      const { name, baseBranch } = project;
      const converted =
        file.kind === "bad"
          ? ({ ok: false, reason: "not JSON" } as const)
          : convertSettings({
              old: file.value,
              extra: { name, baseBranch },
              schema: ProjectSettingsViewSchema,
              known: PROJECT_FIELDS,
            });
      if (!converted.ok) {
        skipped.push({ what: "project settings", id, reason: converted.reason });
        projects.push({ project });
        continue;
      }
      for (const field of converted.unknown) unknownFields.add(`project.${field}`);
      projects.push({ project, settings: converted.settings });
    }

    const stored = new Map(
      documents(db, "canopy.tasks").map((row) => [row.key, row.content] as const),
    );
    for (const [projectId, ids] of Object.entries(index?.projects ?? {})) {
      for (const id of ids) {
        const content = stored.get(id);
        stored.delete(id);
        const doc = z.object({ task: OldTaskSchema }).safeParse(content);
        if (!doc.success) {
          const reason = content === undefined ? "no readable document" : issuesOf(doc.error);
          skipped.push({ what: "task", id, reason });
          continue;
        }
        const old = doc.data.task;
        const filedByThread = old.filedBy.kind === "thread";
        const parsed = TaskSchema.safeParse({
          ...old,
          takenBy: null,
          threads: [],
          filedBy: filedByThread ? { kind: "user" } : old.filedBy,
        });
        if (!parsed.success || parsed.data.id !== id || parsed.data.projectId !== projectId) {
          const reason = parsed.success
            ? "id or projectId differs from the index"
            : issuesOf(parsed.error);
          skipped.push({ what: "task", id, reason });
          continue;
        }
        const links = new Set([...old.threads, ...(old.takenBy === null ? [] : [old.takenBy])]);
        tasks.push({ task: parsed.data, droppedLinks: links.size + (filedByThread ? 1 : 0) });
      }
    }
    // The old server listed tasks through the index only, so the user never saw these.
    for (const id of stored.keys()) {
      skipped.push({ what: "task", id, reason: "not in the task index" });
    }
    unplaced = {
      plans: documents(db, "canopy.plans").length,
      taskReplays: index?.replays.length ?? 0,
      addRequests: Object.keys(registry?.addRequests ?? {}).length,
    };
  } finally {
    db.close();
  }

  const projectIds = new Set([
    ...projects.map(({ project }) => project.id),
    ...skipped.filter((each) => each.what === "project").map((each) => each.id),
  ]);
  const settingsDir = join(configDir, "projects");
  for (const file of existsSync(settingsDir) ? readdirSync(settingsDir) : []) {
    const id = basename(file, ".json");
    if (!file.endsWith(".json") || projectIds.has(id)) continue;
    skipped.push({ what: "project settings", id, reason: "no project has this id" });
  }

  let global: GlobalSettingsView | undefined;
  let smallModel: ModelRef | undefined;
  const config = readJson(join(configDir, "config.json"));
  if (config.kind !== "missing") {
    const file = ConfigFileSchema.safeParse(config.kind === "ok" ? config.value : undefined);
    if (file.success) {
      const { small, ...sizes } = file.data.roleModels;
      if (small !== undefined) {
        const slash = small.indexOf("/");
        smallModel = { provider: small.slice(0, slash), id: small.slice(slash + 1) };
      }
      for (const size of Object.keys(sizes)) unknownFields.add(`config.roleModels.${size}`);
      for (const key of CONFIG_KEYS_WITHOUT_PLACE) {
        if (file.data[key] !== undefined) unknownFields.add(`config.${key}`);
      }
    }
    const converted = file.success
      ? convertSettings({
          old: file.data.settings ?? {},
          extra: {},
          schema: GlobalSettingsViewSchema,
          known: GLOBAL_FIELDS,
        })
      : ({
          ok: false,
          reason: config.kind === "bad" ? "not JSON" : issuesOf(file.error),
        } as const);
    if (converted.ok) {
      global = converted.settings;
      for (const field of converted.unknown) unknownFields.add(`global.${field}`);
    } else {
      skipped.push({ what: "global settings", id: "config.json", reason: converted.reason });
    }
  }

  const denyLists = readDenyLists(join(dataDir, "canopy.sqlite"), skipped);
  const seen = readJson(join(dataDir, "skills-last-seen.json"));
  const lastSeen = LastSeenSchema.safeParse(seen.kind === "ok" ? seen.value : undefined);
  if (seen.kind !== "missing" && !lastSeen.success) {
    skipped.push({ what: "skills", id: "skills-last-seen.json", reason: "unreadable" });
  }

  return {
    projects,
    ...(global === undefined ? {} : { global }),
    ...(smallModel === undefined ? {} : { smallModel }),
    denyLists,
    tasks,
    ...(lastSeen.success ? { lastSeen: lastSeen.data } : {}),
    skipped,
    unknownFields: [...unknownFields].sort(),
    unplaced,
  };
}
