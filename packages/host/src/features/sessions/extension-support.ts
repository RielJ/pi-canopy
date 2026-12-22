/**
 * How much of an extension works in a canopy session, read from what pi's loader kept when the
 * session opened. No extension code runs for it.
 *
 * Tools, events and commands work. Shortcuts, renderers and flags exist only in pi's own terminal
 * UI and command line, so a session here never uses them; those are `skipped`.
 */
import { isAbsolute } from "node:path";
import type { Extension, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import type { ExtensionSupport } from "@/features/protocol/messages";

type Support = Pick<ExtensionSupport, "level" | "skipped">;

function supportOf(extension: Extension): Support {
  const skipped = [
    ...[...extension.shortcuts.keys()].map((key) => `registerShortcut(${key})`),
    ...[...extension.messageRenderers.keys()].map((type) => `registerMessageRenderer(${type})`),
    ...[...(extension.entryRenderers?.keys() ?? [])].map(
      (type) => `registerEntryRenderer(${type})`,
    ),
    ...[...extension.flags.keys()].map((name) => `registerFlag(${name})`),
  ];
  if (skipped.length === 0) return { level: "supported", skipped };
  const works = extension.tools.size + extension.handlers.size + extension.commands.size > 0;
  return { level: works ? "partial" : "unsupported", skipped };
}

/** The extensions of one session, by entry file. Canopy's own inline ones have no file. */
export function extensionSupport(
  { extensions, errors }: Pick<LoadExtensionsResult, "extensions" | "errors">,
  loadedAt: number,
): ExtensionSupport[] {
  return [
    ...extensions.map((extension) => ({
      path: extension.resolvedPath,
      loadedAt,
      ...supportOf(extension),
    })),
    ...errors.map(({ path }) => ({
      path,
      loadedAt,
      level: "unsupported" as const,
      skipped: [],
    })),
  ].filter(({ path }) => isAbsolute(path));
}
