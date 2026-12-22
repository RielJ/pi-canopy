/**
 * Adds to detected extensions how much of each works, from what running pi hosts loaded. Detection
 * finds a file or a folder; a host reports entry files, one or more in a folder or package.
 */
import { realpath, stat } from "node:fs/promises";
import { sep } from "node:path";
import type { ExtensionSupport } from "@pi-canopy/host/protocol/messages";
import type { DetectedExtension } from "../port/extensions";

type Support = NonNullable<DetectedExtension["support"]>;

/** The newest report of each entry file, by real path, without files changed since it loaded. */
async function currentReports(
  reports: readonly ExtensionSupport[],
): Promise<Map<string, ExtensionSupport>> {
  const newest = new Map<string, ExtensionSupport>();
  for (const report of reports) {
    const known = newest.get(report.path);
    if (known === undefined || known.loadedAt < report.loadedAt) newest.set(report.path, report);
  }
  const current = new Map<string, ExtensionSupport>();
  await Promise.all(
    [...newest.values()].map(async (report) => {
      const path = await realpath(report.path).catch(() => undefined);
      if (path === undefined) return;
      const { mtimeMs } = await stat(path);
      if (Math.floor(mtimeMs) <= report.loadedAt) current.set(path, report);
    }),
  );
  return current;
}

/** One level for all entry files of an extension. */
function combine(reports: readonly ExtensionSupport[]): Support | undefined {
  const [first] = reports;
  if (first === undefined) return undefined;
  const same = reports.every(({ level }) => level === first.level);
  return {
    level: same ? first.level : "partial",
    skipped: [...new Set(reports.flatMap(({ skipped }) => skipped))],
  };
}

export async function withSupport(
  detected: readonly DetectedExtension[],
  reports: readonly ExtensionSupport[],
): Promise<DetectedExtension[]> {
  const current = await currentReports(reports);
  return Promise.all(
    detected.map(async (extension) => {
      const root = await realpath(extension.path).catch(() => extension.path);
      const own = [...current].filter(([path]) => path === root || path.startsWith(root + sep));
      const support = combine(own.map(([, report]) => report));
      return support === undefined ? extension : { ...extension, support };
    }),
  );
}
