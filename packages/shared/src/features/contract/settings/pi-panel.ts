import { z } from "zod";
import { RequestIdSchema } from "../route";

/**
 * What the pi settings panel shows: which pi release the hosts load and whether canopy's
 * extension-cache fix is in it, the running hosts, and the extension deny-lists per host class.
 * All of it sits under the `harness: "pi"` settings variant.
 */

/** `interactive` hosts serve Terminal tabs, one session each; `tree` hosts serve tree nodes. */
export const HostClassSchema = z.enum(["interactive", "tree"]);
export type HostClass = z.infer<typeof HostClassSchema>;

/** Why the hosts load the SDK bundled with canopy instead of the installed pi. */
export const BundledReasonSchema = z.enum(["no-install", "release-missing", "untested"]);
export type BundledReason = z.infer<typeof BundledReasonSchema>;

export const PiReleaseSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("installed"), version: z.string().min(1) }),
  z.object({
    source: z.literal("bundled"),
    version: z.string().min(1),
    reason: BundledReasonSchema,
    /** For the user, e.g. which installed version was skipped. */
    note: z.string(),
  }),
]);
export type PiRelease = z.infer<typeof PiReleaseSchema>;

/**
 * How the extension cache is shared across sessions: `patch` (the bundled SDK's pnpm patch),
 * `hook` (the loader hook applied to an installed release), or `none` (it did not apply, so each
 * session evaluates its extensions again).
 */
export const CacheFixSchema = z.enum(["patch", "hook", "none"]);
export type CacheFix = z.infer<typeof CacheFixSchema>;

export const HostViewSchema = z.object({
  hostId: z.string().min(1),
  class: HostClassSchema,
  pid: z.int().positive(),
  /** The pi version this host loaded; differs from the release's after an upgrade until it drains. */
  piVersion: z.string().min(1),
  /** `draining`: takes no new sessions and exits when its last one closes. */
  state: z.enum(["running", "draining"]),
  sessions: z.int().nonnegative(),
  rssBytes: z.int().nonnegative(),
  startedAt: z.int(),
});
export type HostView = z.infer<typeof HostViewSchema>;

/** An extension name as pi lists it: the file or folder name under `extensions/`, or a package. */
export const ExtensionNameSchema = z.string().trim().min(1).max(200);

/** `default`: canopy's own entry. `user`: added or kept by the user in Settings. */
export const DenyEntrySchema = z.object({
  extension: ExtensionNameSchema,
  reason: z.string().trim().min(1).max(500),
  origin: z.enum(["default", "user"]),
});
export type DenyEntry = z.infer<typeof DenyEntrySchema>;

function uniqueExtensions(entries: readonly DenyEntry[]): boolean {
  return new Set(entries.map((entry) => entry.extension)).size === entries.length;
}

export const DenyListSchema = z
  .array(DenyEntrySchema)
  .refine(uniqueExtensions, { message: "an extension is listed twice" });

export const DenyListsSchema = z.object({ interactive: DenyListSchema, tree: DenyListSchema });
export type DenyLists = z.infer<typeof DenyListsSchema>;

export const PiHarnessPanelSchema = z.object({
  release: PiReleaseSchema,
  /** The pi versions canopy is tested with, as a semver range. */
  testedRange: z.string().min(1),
  cacheFix: CacheFixSchema,
  hosts: z.array(HostViewSchema),
  denyLists: DenyListsSchema,
  /** canopy's own lists, for "Restore defaults". */
  defaultDenyLists: DenyListsSchema,
});
export type PiHarnessPanel = z.infer<typeof PiHarnessPanelSchema>;

/**
 * `PUT /harnesses/pi/deny-list`: replaces one host class's list. Running hosts keep their loaded
 * extensions; the list applies to sessions opened afterwards.
 */
export const SetDenyListRequestSchema = z.object({
  requestId: RequestIdSchema,
  hostClass: HostClassSchema,
  entries: DenyListSchema,
});
export type SetDenyListRequest = z.infer<typeof SetDenyListRequestSchema>;
