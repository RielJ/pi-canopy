/**
 * Reads a background run's dir: the `run.json` manifest superpowers' `plan_multi` and
 * `review_multi` write (and the headless `subagent` writes the same layout), plus its member
 * files (option1-rewrite.md "Where run data lives"). Extensions own the format; the schema is
 * loose so a field they add never hides a run.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type BackgroundRunKind,
  BackgroundRunKindSchema,
} from "@pi-canopy/shared/background-runs/background-runs";
import { z } from "zod";

export const RUN_MANIFEST = "run.json";

export const RunMemberSchema = z.looseObject({
  key: z.string(),
  label: z.string(),
  model: z.string(),
  thinking: z.string().optional(),
  tools: z.string().optional(),
  sessionFile: z.string(),
  promptFile: z.string().optional(),
  outputFile: z.string().optional(),
  status: z.enum(["running", "done", "error"]),
  failure: z.string().optional(),
  followups: z.int().nonnegative().optional(),
});
export type RunMember = z.infer<typeof RunMemberSchema>;

export const MultiRunSchema = z.looseObject({
  id: z.string().min(1),
  kind: z.string().min(1),
  task: z.string(),
  cwd: z.string().optional(),
  createdAt: z.string(),
  /** Set once the combined result reached the agent that started the run. */
  deliveredAt: z.string().optional(),
  members: z.array(RunMemberSchema),
});
export type MultiRun = z.infer<typeof MultiRunSchema>;

/** The run's kind as canopy names it; anything the extension adds is `other`. */
export function kindOf(kind: string): BackgroundRunKind {
  const parsed = BackgroundRunKindSchema.safeParse(kind);
  return parsed.success ? parsed.data : "other";
}

/** The run in `dir`, or undefined when it has no readable, valid `run.json` yet. */
export async function readRun(dir: string): Promise<MultiRun | undefined> {
  let text: string;
  try {
    text = await readFile(join(dir, RUN_MANIFEST), "utf8");
  } catch {
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Mid-write: superpowers writes the manifest with a plain writeFile.
    return undefined;
  }
  const parsed = MultiRunSchema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

/** True once the run's result was delivered and no member is still going. */
export function isSettled(run: MultiRun): boolean {
  return run.deliveredAt !== undefined && run.members.every((m) => m.status !== "running");
}
