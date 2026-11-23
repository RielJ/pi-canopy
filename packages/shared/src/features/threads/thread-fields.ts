import type { z } from "zod";
import { ThreadDocSchema } from "./thread-doc";

/** Field schemas reused by the API and sync contracts, taken from `ThreadDoc` so they cannot drift. */
export const ThreadKindSchema = ThreadDocSchema.shape.kind;
export type ThreadKind = z.infer<typeof ThreadKindSchema>;

export const ThreadModeSchema = ThreadDocSchema.shape.mode;
export type ThreadMode = z.infer<typeof ThreadModeSchema>;

export const ThreadLifecycleSchema = ThreadDocSchema.shape.lifecycle;
export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>;

export const RepoSchema = ThreadDocSchema.shape.repo.unwrap();
export type Repo = z.infer<typeof RepoSchema>;
