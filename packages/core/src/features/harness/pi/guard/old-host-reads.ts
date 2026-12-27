/**
 * The folder "Always allow" saves, for an approval request of a host that started before the guard
 * sent `readFolders` (954e9bec). Without it the card has only Approve and Deny.
 *
 * Delete this file, and its call in `pi-harness.ts`, once no such host can run: `HostManager` drains
 * hosts on older code, so that is when every open session has slept or closed once since the update.
 */
import {
  outsideReadReason,
  readFolder,
  realTarget,
  toolTargetPath,
} from "@pi-canopy/host/protocol/tool-paths";
import { z } from "zod";

/** The whole input of pi's `read`. Any other key could name a path the reason does not. */
const PlainRead = z.strictObject({
  path: z.string().min(1),
  offset: z.number().nullish(),
  limit: z.number().nullish(),
});

/**
 * Undefined unless the call is pi's `read` of exactly one path, and that path is the one the guard
 * asks about: the old guard names only the first of several, and a guess here would let an allowed
 * folder approve a read nobody saw.
 */
export async function oldHostReadFolders({
  request,
  cwd,
}: {
  readonly request: {
    readonly toolName: string;
    readonly reason: string;
    readonly input?: unknown;
  };
  /** The folder the session opened in, which the guard resolves paths against. */
  readonly cwd: string;
}): Promise<string[] | undefined> {
  if (request.toolName !== "read") return undefined;
  const input = PlainRead.safeParse(request.input);
  if (!input.success) return undefined;
  const target = await realTarget(toolTargetPath(cwd, input.data.path));
  if (request.reason !== outsideReadReason(target)) return undefined;
  const folder = await readFolder(target);
  return folder === undefined ? undefined : [folder];
}
