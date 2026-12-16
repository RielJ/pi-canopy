/**
 * The contract between the installs routes (`feature.ts`) and the two installers
 * (`skill-installer.ts`, `package-installer.ts`). The routes validate requests, resolve the
 * target's project path, run the per-scope queue (FR-22), keep staged previews and map
 * {@link InstallError} to `install_failed` / `conflict` / `bad_request` responses. Installers do
 * the work and roll back their own partial state before throwing (FR-30).
 */
import type {
  AvailableUpdate,
  InstalledItem,
  InstallRef,
  InstallScope,
  PackagePreview,
  SkillPick,
  SkillPreview,
  UpdatePreview,
} from "@pi-canopy/shared/installs/install";

/** A resolved install target: its scope plus the folders it acts on. */
export type ResolvedTarget = {
  readonly scope: InstallScope;
  /** Set for a project scope. */
  readonly projectId?: string;
  readonly projectPath?: string;
  /** `<project>/.pi` or `~/.pi/agent`. */
  readonly piDir: string;
  /** `<project>/.pi/skills` or `~/.pi/agent/skills`. */
  readonly skillsDir: string;
};

/**
 * A failure the routes turn into an API error. `install_failed` carries the last output lines
 * (FR-31). Partial state is already rolled back when this is thrown.
 */
export class InstallError extends Error {
  readonly code: "install_failed" | "conflict" | "bad_request" | "not_found";
  readonly outputTail: readonly string[];

  constructor({
    code,
    message,
    outputTail = [],
  }: {
    code: InstallError["code"];
    message: string;
    outputTail?: readonly string[];
  }) {
    super(message);
    this.name = "InstallError";
    this.code = code;
    this.outputTail = outputTail;
  }
}

/** What a staged preview holds besides its public shape; installers keep private data here. */
export type Staged<P> = {
  readonly preview: P;
  /** Deletes the staging folder. Called on install, expiry and server stop. */
  dispose(): Promise<void>;
};

export type InstallOutcome = {
  readonly installed: readonly InstalledItem[];
  readonly toolsNeedRestart: boolean;
};

/** Shared by both installers: preview → install, check → preview update → apply, uninstall. */
export interface Installer<P, Pick> {
  /** Stage `source` for `target`. Throws `bad_request` for an unknown source form (FR-7). */
  preview(input: {
    source: string;
    target: ResolvedTarget;
    previewId: string;
    expiresAt: number;
  }): Promise<Staged<P>>;
  install(input: {
    staged: Staged<P>;
    target: ResolvedTarget;
    picks: Pick;
    scriptsAllowed: boolean;
  }): Promise<InstallOutcome>;
  /** Canopy-installed items of this kind in the target with a newer commit or version. */
  checkUpdates(target: ResolvedTarget): Promise<{
    updates: AvailableUpdate[];
    failed: { ref: InstallRef; message: string }[];
  }>;
  previewUpdate(input: {
    ref: InstallRef;
    target: ResolvedTarget;
    previewId: string;
    expiresAt: number;
  }): Promise<Staged<UpdatePreview>>;
  /** FR-26: the item's switch keeps its state. */
  applyUpdate(input: {
    staged: Staged<UpdatePreview>;
    target: ResolvedTarget;
    scriptsAllowed: boolean;
  }): Promise<InstallOutcome>;
  /** FR-27, FR-28: refused with `conflict` when the item has no canopy record. */
  uninstall(input: { ref: InstallRef; target: ResolvedTarget }): Promise<{
    toolsNeedRestart: boolean;
  }>;
}

export type SkillInstaller = Installer<SkillPreview, readonly SkillPick[]>;
export type PackageInstaller = Installer<PackagePreview, undefined>;
