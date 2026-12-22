/**
 * Settings' extension switches and deny list, in the terms the pi host uses. The switches are keyed
 * by extension id (`package-id.ts`, `detect-extensions.ts`); the host leaves extensions out by name
 * (`@pi-canopy/host/protocol/deny-defaults`). This is the one place that maps between them.
 */
import { basename } from "node:path";
import { type DenyEntry, packageName } from "@pi-canopy/host/protocol/deny-defaults";
import type { Switches } from "@pi-canopy/shared/settings/project-settings";
import type { DetectedExtension } from "@/features/harness/port/extensions";
import { unversionedSource } from "../records";

const REASON = "switched off in Settings";

const PACKAGE_ID = /^package:(user|project):(.+)$/s;
const FOLDER_ID = /^(global|project):(.+)$/s;

/** The host's deny entries for the extensions `switches` turns off. An id of no known form has none. */
export function switchedOff(switches: Readonly<Switches>): DenyEntry[] {
  return Object.entries(switches).flatMap(([id, on]) => (on ? [] : entriesFor(id)));
}

function entriesFor(id: string): DenyEntry[] {
  const [, piScope, source] = PACKAGE_ID.exec(id) ?? [];
  if (piScope !== undefined && source !== undefined) {
    const scope = piScope === "user" ? "global" : "project";
    // The host matches an npm package of any version (F161).
    const only = { kind: "package", scope, source: unversionedSource(source) } as const;
    return [{ name: packageName(source), reason: REASON, only }];
  }
  const [, folder, name] = FOLDER_ID.exec(id) ?? [];
  if (folder === undefined || name === undefined) return [];
  const scope = folder === "global" ? "global" : "project";
  // The id has no file extension, and the host names a single-file extension with it.
  return [name, `${name}.ts`, `${name}.js`].map((file) => ({
    name: file,
    reason: REASON,
    only: { kind: "folder", scope },
  }));
}

/** Why a node never loads `extension`, or undefined when the deny list does not name it. */
export function denyReason({
  extension: { id, path },
  deny,
}: {
  extension: Pick<DetectedExtension, "id" | "path">;
  deny: readonly Pick<DenyEntry, "name" | "reason">[];
}): string | undefined {
  const source = PACKAGE_ID.exec(id)?.[2];
  const name = source === undefined ? basename(path) : packageName(source);
  return deny.find((entry) => entry.name === name)?.reason;
}
