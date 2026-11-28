import { shortIds } from "@pi-canopy/shared/threads/short-id";
import type { ThreadProjection } from "./projection";

/**
 * Short ids (W11.1, W12.5) of every live thread in every root. Deleted threads are left out, so a
 * deleted thread never lengthens a live one's short id.
 */
export function liveShortIds(
  projection: Pick<ThreadProjection, "threads">,
): ReadonlyMap<string, string> {
  return shortIds(
    projection
      .threads()
      .filter((thread) => thread.doc.deletedAt === undefined)
      .map((thread) => thread.id),
  );
}

/** The short id of `id` in `ids`, or `id` itself when it is not there (a deleted thread). */
export function shortIdOf(ids: ReadonlyMap<string, string>, id: string): string {
  return ids.get(id) ?? id;
}
