/**
 * The file a host writes at `<dataDir>/hosts/<id>.json` so the server can find it after a restart
 * (option1-rewrite.md, "Processes"). The host writes it atomically; the server only reads it.
 *
 * The server imports this file as source, so it uses relative imports only.
 */
import { join } from "node:path";
import { z } from "zod";
import { HostClass } from "./messages";

export const HostState = z.enum(["running", "draining"]);
export type HostState = z.infer<typeof HostState>;

export const HostRecord = z.object({
  hostId: z.string().min(1),
  hostClass: HostClass,
  protocolVersion: z.int().positive(),
  /** The canopy code it runs (`host-code.ts`). A host from before this field has none. */
  code: z.string().min(1).optional(),
  pid: z.int().positive(),
  /** The host's process group; the host is its leader (spawned `detached`). */
  pgid: z.int().positive(),
  socket: z.string().min(1),
  pi: z.object({
    version: z.string().min(1),
    source: z.enum(["installed", "bundled"]),
    /** The release folder the host imported pi from; absent for the bundled SDK. */
    releaseDir: z.string().min(1).optional(),
  }),
  state: HostState,
  startedAt: z.iso.datetime(),
});
export type HostRecord = z.infer<typeof HostRecord>;

/** macOS caps a unix socket path at 104 bytes including the terminator. */
export const MAX_SOCKET_PATH_BYTES = 103;

export function hostsDir(dataDir: string): string {
  return join(dataDir, "hosts");
}

export function hostRecordPath(dataDir: string, hostId: string): string {
  return join(hostsDir(dataDir), `${hostId}.json`);
}

export function hostSocketPath(dataDir: string, hostId: string): string {
  return join(hostsDir(dataDir), `${hostId}.sock`);
}

/** Host ids become file names: lowercase letters, digits and dashes. */
export const HostId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
