/**
 * Staged previews by id (spec §5): kept until install, expiry (15 minutes) or server stop, and
 * disposed (their staging folder deleted) on each.
 */
import type {
  InstallTarget,
  PackagePreview,
  SkillPreview,
  UpdatePreview,
} from "@pi-canopy/shared/installs/install";
import type { ResolvedTarget, Staged } from "./installer";

export const PREVIEW_TTL_MS = 15 * 60 * 1000;

/** What a preview id stands for. `target` is the request's target, `resolved` its folders. */
export type PreviewEntry =
  | {
      readonly type: "skill";
      readonly staged: Staged<SkillPreview>;
      readonly target: InstallTarget;
      readonly resolved: ResolvedTarget;
    }
  | {
      readonly type: "package";
      readonly staged: Staged<PackagePreview>;
      readonly target: InstallTarget;
      readonly resolved: ResolvedTarget;
    }
  | {
      readonly type: "update";
      readonly kind: "skill" | "package";
      readonly staged: Staged<UpdatePreview>;
      readonly target: InstallTarget;
      readonly resolved: ResolvedTarget;
    };

export type PreviewLookup =
  | { readonly kind: "found"; readonly entry: PreviewEntry }
  | { readonly kind: "expired" }
  | { readonly kind: "missing" };

export type PreviewStore = {
  add(input: { id: string; entry: PreviewEntry; expiresAt: number }): void;
  /** Look an id up without removing it. An expired entry is disposed and reported as expired. */
  get(id: string): Promise<PreviewLookup>;
  /** Remove the entry and dispose its staging folder. */
  release(id: string): Promise<void>;
  /** Dispose every entry (server stop). */
  close(): Promise<void>;
  size(): number;
};

type Held = { entry: PreviewEntry; expiresAt: number; timer: NodeJS.Timeout };

export function createPreviewStore({
  now = Date.now,
  onDisposeError,
}: {
  now?: () => number;
  /** A failed dispose leaves a folder that the next server start deletes; log it. */
  onDisposeError?: (error: unknown) => void;
} = {}): PreviewStore {
  const held = new Map<string, Held>();

  async function release(id: string): Promise<void> {
    const item = held.get(id);
    if (item === undefined) return;
    held.delete(id);
    clearTimeout(item.timer);
    await item.entry.staged.dispose().catch((error: unknown) => onDisposeError?.(error));
  }

  return {
    add({ id, entry, expiresAt }) {
      const timer = setTimeout(() => void release(id), Math.max(0, expiresAt - now()));
      timer.unref();
      held.set(id, { entry, expiresAt, timer });
    },
    async get(id) {
      const item = held.get(id);
      if (item === undefined) return { kind: "missing" };
      if (item.expiresAt <= now()) {
        await release(id);
        return { kind: "expired" };
      }
      return { kind: "found", entry: item.entry };
    },
    release,
    async close() {
      await Promise.all([...held.keys()].map(release));
    },
    size: () => held.size,
  };
}
