import type { ExtensionView } from "@pi-canopy/shared/extensions/extension-view";
import type {
  InstallRef,
  InstallScope,
  InstallTarget,
} from "@pi-canopy/shared/contract/installs/install";
import type { SkillView } from "@pi-canopy/shared/contract/installs/skills-extensions";

/** The extension id prefix the server gives a pi package (`package:<source>`). */
const PACKAGE_ID_PREFIX = "package:";

/**
 * The package's source without its version, as the server keys its install records:
 * `npm:pi-foo@1.2.3` → `npm:pi-foo`, `npm:@scope/pi-foo@1.2.3` → `npm:@scope/pi-foo`. Git and local
 * sources come back unchanged. Mirrors `unversionedSource` in the server's `installs/records.ts`.
 */
export function unversionedSource(source: string): string {
  const npm = /^npm:(@[^/@]+\/[^@]+|[^@]+)(?:@.*)?$/.exec(source);
  return npm?.[1] === undefined ? source : `npm:${npm[1]}`;
}

/** The scope folder a row lives in: the project's `.pi` or `~/.pi/agent`. */
export function rowTarget(scope: InstallScope, projectId: string): InstallTarget {
  return scope === "global" ? { scope: "global" } : { scope: "project", projectId };
}

/**
 * The ref Update and Uninstall act on, or `undefined` when the row has no actions: pi-canopy did
 * not install it (FR-24), or it is a skill bundled in a package, which goes with the package (FR-16).
 */
export function skillRef(skill: Pick<SkillView, "name" | "installedBy" | "fromPackage">) {
  if (skill.installedBy !== "canopy" || skill.fromPackage !== undefined) return undefined;
  return { kind: "skill", name: skill.name } satisfies InstallRef;
}

/** {@link skillRef} for an extension: only a canopy-installed pi package has actions. */
export function extensionRef(extension: Pick<ExtensionView, "id" | "source" | "installedBy">) {
  if (extension.installedBy !== "canopy" || extension.source !== "package") return undefined;
  if (!extension.id.startsWith(PACKAGE_ID_PREFIX)) return undefined;
  const source = unversionedSource(extension.id.slice(PACKAGE_ID_PREFIX.length));
  return { kind: "package", source } satisfies InstallRef;
}

/** One key per item and scope, for matching check results to rows. */
export function refKey(ref: InstallRef, target: InstallTarget): string {
  const id = ref.kind === "skill" ? ref.name : ref.source;
  return `${target.scope}:${ref.kind}:${id}`;
}

/** The name a dialog shows for a ref: the skill name or the package source. */
export function refLabel(ref: InstallRef): string {
  return ref.kind === "skill" ? ref.name : ref.source;
}
