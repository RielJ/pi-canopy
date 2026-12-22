/**
 * Install routes (install spec W1–W6): preview, install, check-updates, update-preview, update and
 * uninstall for skills and pi packages. Skills go to the {@link SkillInstaller}; packages go to an
 * injected {@link PackageInstaller}.
 *
 * The feature owns what both installers share: the request target (a project id → its folder),
 * the global confirmation (W4), staged previews by id (15-minute expiry, disposed on install,
 * expiry and stop), the per-folder queue and timeout (FR-19, FR-20), the API error mapping
 * (FR-31), and the switches around a skill install (FR-15) and uninstall (FR-27).
 *
 * Injected by the composer:
 * - `projectPath(projectId)`: the project's folder. Unknown id: 404.
 * - `switches.setSkill`: writes or clears (`mode: undefined`) one skill mode in the target's
 *   settings (the projects service's `putProjectSettings` / `putGlobalSettings`).
 *   `switches.setExtension` is the same for an extension id; the package installer uses it.
 * - `forgetLastSeen`: drops an uninstalled skill from the skills feature's last-seen store, so
 *   Settings shows no "missing" row for it.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  INSTALL_OUTPUT_TAIL_MAX,
  type AvailableUpdate,
  type CheckUpdatesResponse,
  type InstallKind,
  type InstallPreview,
  type InstallRef,
  type InstallResponse,
  type InstallTarget,
  type UninstallResponse,
  type UpdatePreview,
} from "@pi-canopy/shared/installs/install";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { SkillMode } from "@pi-canopy/shared/settings/project-settings";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import {
  InstallError,
  type InstallOutcome,
  type PackageInstaller,
  type ResolvedTarget,
  type SkillInstaller,
} from "./installer";
import { packageExtensionId } from "./packages/package-id";
import { createPreviewStore, PREVIEW_TTL_MS, type PreviewEntry } from "./previews";
import { listPackageRecords } from "./records";
import { createScopeQueue, INSTALL_TIMEOUT_MS, withTimeout } from "./queue";
import { createSkillInstaller } from "./skill-installer";
import { resolveGlobalTarget, resolveProjectTarget } from "./targets";

type MaybePromise<T> = T | Promise<T>;

export type InstallSwitches = {
  /** `mode: undefined` clears the skill's mode (the default, manual, applies). */
  setSkill(input: {
    target: InstallTarget;
    name: string;
    mode: SkillMode | undefined;
  }): MaybePromise<void>;
  setExtension(input: {
    target: InstallTarget;
    id: string;
    enabled: boolean | undefined;
  }): MaybePromise<void>;
  /** The extension's switch in the target's settings; `undefined` when none is set. */
  getExtension(input: { target: InstallTarget; id: string }): MaybePromise<boolean | undefined>;
};

export type InstallsFeatureOptions = {
  /** Default `os.homedir()`; tests use a temp folder. */
  readonly homeDir?: string;
  readonly projectPath: (projectId: string) => MaybePromise<string | undefined>;
  /** Default: the `skills`-library installer staging under {@link tempDir}. */
  readonly skillInstaller?: SkillInstaller;
  /** Unset: package requests fail with 400 "Package installs are not available". */
  readonly packageInstaller?: PackageInstaller;
  readonly switches: InstallSwitches;
  readonly forgetLastSeen: (input: { target: InstallTarget; name: string }) => MaybePromise<void>;
  readonly now?: () => number;
  /** Staging root, emptied at start. Default `<dataDir>/install-staging`. */
  readonly tempDir?: string;
  /** FR-20. Default 5 minutes; tests shorten it. */
  readonly timeoutMs?: number;
};

/** How long a mutating request's response is replayed for the same `requestId`. */
const REPLAY_MAX = 200;

const INSTALL_ERROR_STATUS = {
  install_failed: 502,
  conflict: 409,
  bad_request: 400,
  not_found: 404,
} as const;

function installApiError(error: InstallError): ApiRouteError {
  return new ApiRouteError({
    status: INSTALL_ERROR_STATUS[error.code],
    code: error.code,
    message: error.message,
    ...(error.code === "install_failed"
      ? { outputTail: error.outputTail.slice(-INSTALL_OUTPUT_TAIL_MAX) }
      : {}),
  });
}

/**
 * The responses of one route by `requestId`, oldest dropped past {@link REPLAY_MAX}. One cache
 * per route: the same `requestId` on two routes is two requests (F44), and each cache keeps its
 * route's response type.
 */
type Replays<T> = {
  get(requestId: string): T | undefined;
  set(requestId: string, response: T): void;
};

function createReplays<T>(): Replays<T> {
  const cache = new Map<string, T>();
  return {
    get: (requestId) => cache.get(requestId),
    set(requestId, response) {
      cache.set(requestId, response);
      const oldest = cache.keys().next();
      if (cache.size > REPLAY_MAX && oldest.done !== true) cache.delete(oldest.value);
    },
  };
}

export function createInstallsFeature(options: InstallsFeatureOptions): ServerFeature {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? INSTALL_TIMEOUT_MS;
  const queue = createScopeQueue({ timeoutMs });
  let log: Logger | undefined;
  const previews = createPreviewStore({
    now,
    onDisposeError: (error) => log?.warn({ err: error }, "could not delete a staging folder"),
  });
  let skillInstaller = options.skillInstaller;
  const installReplays = createReplays<InstallResponse>();
  const updateReplays = createReplays<InstallResponse>();
  const uninstallReplays = createReplays<UninstallResponse>();

  async function resolveTarget(target: InstallTarget): Promise<ResolvedTarget> {
    if (target.scope === "global") return resolveGlobalTarget(options.homeDir);
    const projectPath = await options.projectPath(target.projectId);
    if (projectPath === undefined) {
      throw new InstallError({ code: "not_found", message: "No such project" });
    }
    return resolveProjectTarget({ projectId: target.projectId, projectPath });
  }

  function skills(): SkillInstaller {
    if (skillInstaller === undefined) throw new Error("installs: routes() has not run");
    return skillInstaller;
  }

  function packages(): PackageInstaller {
    if (options.packageInstaller === undefined) {
      throw new InstallError({
        code: "bad_request",
        message: "Package installs are not available",
      });
    }
    return options.packageInstaller;
  }

  function installerFor(kind: InstallKind): SkillInstaller | PackageInstaller {
    return kind === "skill" ? skills() : packages();
  }

  async function staged(previewId: string): Promise<PreviewEntry> {
    const found = await previews.get(previewId);
    if (found.kind === "expired") {
      throw new InstallError({ code: "not_found", message: "The preview expired; preview again" });
    }
    if (found.kind === "missing") {
      throw new InstallError({ code: "not_found", message: "No such preview; preview again" });
    }
    return found.entry;
  }

  function requireConfirmed(target: InstallTarget, globalConfirmed: boolean): void {
    if (target.scope === "global" && !globalConfirmed) {
      throw new InstallError({
        code: "bad_request",
        message: "A global install needs globalConfirmed: it applies to every project",
      });
    }
  }

  /**
   * FR-15: a new skill starts manual, so it never joins the catalog until the user picks Auto; on
   * failure its mode is cleared again.
   */
  async function installSkills(
    entry: Extract<PreviewEntry, { type: "skill" }>,
    picks: readonly { name: string; rename?: string | undefined }[],
  ): Promise<InstallOutcome> {
    const names = picks.map((pick) => pick.rename ?? pick.name);
    const set = (mode: SkillMode | undefined) =>
      Promise.all(
        names.map((name) => options.switches.setSkill({ target: entry.target, name, mode })),
      );
    await set("manual");
    try {
      return await skills().install({
        staged: entry.staged,
        target: entry.resolved,
        picks,
        scriptsAllowed: false,
      });
    } catch (error) {
      await set(undefined).catch((reset: unknown) =>
        log?.warn({ err: reset }, "could not clear the switches of a failed install"),
      );
      throw error;
    }
  }

  async function install(body: {
    previewId: string;
    picks?: { name: string; rename?: string | undefined }[] | undefined;
    scriptsAllowed: boolean;
    globalConfirmed: boolean;
  }): Promise<InstallResponse> {
    const entry = await staged(body.previewId);
    if (entry.type === "update") {
      throw new InstallError({ code: "bad_request", message: "This is an update preview" });
    }
    requireConfirmed(entry.target, body.globalConfirmed);
    const outcome = await queue.run(entry.resolved.piDir, async () => {
      if (entry.type === "package") {
        return packages().install({
          staged: entry.staged,
          target: entry.resolved,
          picks: undefined,
          scriptsAllowed: body.scriptsAllowed,
        });
      }
      if (body.picks === undefined) {
        throw new InstallError({ code: "bad_request", message: "Pick at least one skill" });
      }
      return installSkills(entry, body.picks);
    });
    await previews.release(body.previewId);
    return { installed: [...outcome.installed], toolsNeedRestart: outcome.toolsNeedRestart };
  }

  async function applyUpdate(body: {
    previewId: string;
    scriptsAllowed: boolean;
    globalConfirmed: boolean;
  }): Promise<InstallResponse> {
    const entry = await staged(body.previewId);
    if (entry.type !== "update") {
      throw new InstallError({ code: "bad_request", message: "This is not an update preview" });
    }
    requireConfirmed(entry.target, body.globalConfirmed);
    const outcome = await queue.run(entry.resolved.piDir, async () => {
      const result = await installerFor(entry.kind).applyUpdate({
        staged: entry.staged,
        target: entry.resolved,
        scriptsAllowed: body.scriptsAllowed,
      });
      await movePackageSwitch(entry).catch((error: unknown) =>
        log?.warn({ err: error }, "could not move an updated package's switch"),
      );
      return result;
    });
    await previews.release(body.previewId);
    return { installed: [...outcome.installed], toolsNeedRestart: outcome.toolsNeedRestart };
  }

  /**
   * FR-26 for packages: the extension id names the pinned version, so after an update the switch
   * moves from `<source>@<from>` to `<source>@<to>` in the same scope with its value kept.
   */
  async function movePackageSwitch(entry: Extract<PreviewEntry, { type: "update" }>) {
    const { ref, from, to } = entry.staged.preview;
    if (ref.kind !== "package" || from === to) return;
    const scope = entry.resolved.scope;
    const oldId = packageExtensionId({ scope, source: `${ref.source}@${from}` });
    const newId = packageExtensionId({ scope, source: `${ref.source}@${to}` });
    const enabled = await options.switches.getExtension({ target: entry.target, id: oldId });
    if (enabled === undefined) return;
    await options.switches.setExtension({ target: entry.target, id: newId, enabled });
    await options.switches.setExtension({ target: entry.target, id: oldId, enabled: undefined });
  }

  /**
   * FR-28: switch the package's extensions off before its files go, and clear the key once they
   * are gone. A failed uninstall puts the switch back as it was.
   */
  async function uninstallPackage(
    ref: Extract<InstallRef, { kind: "package" }>,
    target: InstallTarget,
    resolved: ResolvedTarget,
  ): Promise<{ toolsNeedRestart: boolean }> {
    const record = (await listPackageRecords(resolved.piDir)).get(ref.source);
    const id =
      record === undefined
        ? undefined
        : packageExtensionId({ scope: resolved.scope, source: record.source });
    if (id === undefined) return packages().uninstall({ ref, target: resolved });
    const before = await options.switches.getExtension({ target, id });
    await options.switches.setExtension({ target, id, enabled: false });
    try {
      const result = await packages().uninstall({ ref, target: resolved });
      await options.switches.setExtension({ target, id, enabled: undefined });
      return result;
    } catch (error) {
      await Promise.resolve(options.switches.setExtension({ target, id, enabled: before })).catch(
        (reset: unknown) => log?.warn({ err: reset }, "could not restore a package's switch"),
      );
      throw error;
    }
  }

  async function uninstall(body: {
    ref: InstallRef;
    target: InstallTarget;
  }): Promise<UninstallResponse> {
    const resolved = await resolveTarget(body.target);
    const { ref } = body;
    return queue.run(resolved.piDir, async () => {
      const result =
        ref.kind === "package"
          ? await uninstallPackage(ref, body.target, resolved)
          : await skills().uninstall({ ref, target: resolved });
      if (ref.kind === "skill") {
        // FR-27: the folder is gone; its switch and last-seen row go with it.
        await options.switches.setSkill({
          target: body.target,
          name: ref.name,
          mode: undefined,
        });
        await options.forgetLastSeen({ target: body.target, name: ref.name });
      }
      return { toolsNeedRestart: result.toolsNeedRestart };
    });
  }

  async function previewInstall(body: {
    kind: InstallKind;
    source: string;
    target: InstallTarget;
  }): Promise<InstallPreview> {
    const resolved = await resolveTarget(body.target);
    const previewId = randomUUID();
    const expiresAt = now() + PREVIEW_TTL_MS;
    const input = { source: body.source, target: resolved, previewId, expiresAt };
    if (body.kind === "skill") {
      const result = await withTimeout({ promise: skills().preview(input), ms: timeoutMs });
      previews.add({
        id: previewId,
        entry: { type: "skill", staged: result, target: body.target, resolved },
        expiresAt,
      });
      return result.preview;
    }
    const result = await withTimeout({ promise: packages().preview(input), ms: timeoutMs });
    previews.add({
      id: previewId,
      entry: { type: "package", staged: result, target: body.target, resolved },
      expiresAt,
    });
    return result.preview;
  }

  async function previewUpdate(body: {
    ref: InstallRef;
    target: InstallTarget;
  }): Promise<UpdatePreview> {
    const resolved = await resolveTarget(body.target);
    const previewId = randomUUID();
    const expiresAt = now() + PREVIEW_TTL_MS;
    const result = await withTimeout({
      promise: installerFor(body.ref.kind).previewUpdate({
        ref: body.ref,
        target: resolved,
        previewId,
        expiresAt,
      }),
      ms: timeoutMs,
    });
    previews.add({
      id: previewId,
      entry: {
        type: "update",
        kind: body.ref.kind,
        staged: result,
        target: body.target,
        resolved,
      },
      expiresAt,
    });
    return result.preview;
  }

  async function checkUpdates(body: {
    kind: InstallKind;
    target: InstallTarget;
  }): Promise<CheckUpdatesResponse> {
    const resolved = await resolveTarget(body.target);
    const result = await withTimeout({
      promise: installerFor(body.kind).checkUpdates(resolved),
      ms: timeoutMs,
    });
    const updates: AvailableUpdate[] = [...result.updates];
    return { updates, failed: [...result.failed] };
  }

  /** Run `work`; an `InstallError` becomes its API error, anything else the 500 path. */
  async function respond<T>(
    work: () => Promise<T>,
    replay?: { readonly cache: Replays<T>; readonly requestId: string },
  ): Promise<T> {
    const replayed = replay?.cache.get(replay.requestId);
    if (replayed !== undefined) return replayed;
    try {
      const result = await work();
      replay?.cache.set(replay.requestId, result);
      return result;
    } catch (error) {
      if (error instanceof InstallError) throw installApiError(error);
      throw error;
    }
  }

  return {
    name: "installs",
    async routes({ api, paths, log: featureLog }) {
      log = featureLog;
      const stagingRoot = options.tempDir ?? join(paths.dataDir, "install-staging");
      // Spec §5: staging folders left by a stopped server are deleted at start.
      await rm(stagingRoot, { recursive: true, force: true });
      await mkdir(stagingRoot, { recursive: true });
      skillInstaller ??= createSkillInstaller({ homeDir: options.homeDir, stagingRoot, now });

      const r = contractRoutes;
      registerRoute<typeof r.previewInstall, ApiEnv>(api, r.previewInstall, ({ body }) =>
        respond(() => previewInstall(body)),
      );
      registerRoute<typeof r.install, ApiEnv>(api, r.install, ({ body }) =>
        respond(() => install(body), { cache: installReplays, requestId: body.requestId }),
      );
      registerRoute<typeof r.checkInstallUpdates, ApiEnv>(api, r.checkInstallUpdates, ({ body }) =>
        respond(() => checkUpdates(body)),
      );
      registerRoute<typeof r.previewInstallUpdate, ApiEnv>(
        api,
        r.previewInstallUpdate,
        ({ body }) => respond(() => previewUpdate(body)),
      );
      registerRoute<typeof r.applyInstallUpdate, ApiEnv>(api, r.applyInstallUpdate, ({ body }) =>
        respond(() => applyUpdate(body), { cache: updateReplays, requestId: body.requestId }),
      );
      registerRoute<typeof r.uninstall, ApiEnv>(api, r.uninstall, ({ body }) =>
        respond(() => uninstall(body), { cache: uninstallReplays, requestId: body.requestId }),
      );
    },
    async close() {
      await previews.close();
    },
  };
}
