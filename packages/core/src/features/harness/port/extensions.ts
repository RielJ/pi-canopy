/**
 * What the skills feature reads from a harness's extension detection. Detection lists and reads
 * files only; it never runs extension code.
 */
import type { ExtensionLevel, ExtensionSource } from "@pi-canopy/shared/installs/skills-extensions";
import type { InstallScope, InstalledBy } from "@pi-canopy/shared/installs/install";

/** One extension a harness found on disk. */
export type DetectedExtension = {
  /**
   * Stable id: `<source>:<name>`; for a package `package:user:<settings source>` or
   * `package:project:<settings source>` (install FR-32).
   */
  readonly id: string;
  readonly path: string;
  readonly source: ExtensionSource;
  /** The settings that own it: a package's settings file, else the folder it is in. */
  readonly scope: InstallScope;
  /** `canopy` for a package with a canopy install record in its scope (FR-24). */
  readonly installedBy: InstalledBy;
  /**
   * One line about the extension: its `package.json` `description`, or the first comment at the
   * top of its file. Absent when neither exists.
   */
  readonly description?: string;
  /** Why it never loads in a thread, whatever its switch says. Absent: its switch decides. */
  readonly denied?: string;
  /** What pi-canopy runs in the place of a denied extension. Absent when nothing does. */
  readonly builtIn?: string;
  /** Why agents run without it although a session of its own process loads it. */
  readonly agentsWithout?: string;
  /** How much of it works, from a session that loaded it. Absent: none has, so it is unknown. */
  readonly support?: {
    readonly level: Exclude<ExtensionLevel, "unknown">;
    /** The calls that do nothing, such as `registerShortcut(ctrl+k)`. */
    readonly skipped: readonly string[];
  };
};
