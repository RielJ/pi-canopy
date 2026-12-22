/**
 * Extension ids of pi packages (install spec FR-32): `package:user:<source>` for a package named in
 * `~/.pi/agent/settings.json`, `package:project:<source>` for one in `<project>/.pi/settings.json`.
 * An npm source has no version in the id, so a switch survives a version change (F161).
 *
 * Before the install work, packages were read from the global settings only and had the id
 * `package:<source>`. Stored switches and thread rows may still carry that form; it maps to
 * `package:user:<source>` (§9).
 */
import type { InstallScope } from "@pi-canopy/shared/installs/install";
import { unversionedSource } from "../records";

/** pi's name for an install scope: canopy `global` is pi's `user`. */
export type PiScope = "user" | "project";

export function piScopeOf(scope: InstallScope): PiScope {
  return scope === "global" ? "user" : "project";
}

const PACKAGE_PREFIX = "package:";
const SCOPED = /^package:(user|project):/;

export function packageExtensionId({
  scope,
  source,
}: {
  scope: InstallScope;
  source: string;
}): string {
  return `${PACKAGE_PREFIX}${piScopeOf(scope)}:${unversionedSource(source)}`;
}

/**
 * `package:<source>` becomes `package:user:<source>`, and an npm version is dropped. An id of no
 * package is returned unchanged.
 */
export function migrateExtensionId(id: string): string {
  if (!id.startsWith(PACKAGE_PREFIX)) return id;
  const prefix = SCOPED.exec(id)?.[0];
  const source = id.slice((prefix ?? PACKAGE_PREFIX).length);
  return `${prefix ?? `${PACKAGE_PREFIX}user:`}${unversionedSource(source)}`;
}

/**
 * A switch map with every old package id renamed (§9). When the map already has the new id too,
 * the new id's value wins and the old entry is dropped.
 */
export function migrateExtensionSwitches(
  switches: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const migrated: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(switches)) {
    const next = migrateExtensionId(id);
    if (next !== id && Object.hasOwn(switches, next)) continue;
    migrated[next] = on;
  }
  return migrated;
}
