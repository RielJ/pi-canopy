import { z } from "zod";
import { HarnessIdSchema } from "../harness";
import type { ProjectId } from "../keys";
import { RequestIdSchema } from "../route";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "../threads/image-attachment";
import { WhenBusySchema } from "../threads/message-requests";

/** Where a step stands. The default-harness step cannot be skipped (pi-kit PS-1, PS-1b). */
export const SetupStepStatusSchema = z.enum(["todo", "done", "skipped"]);
export type SetupStepStatus = z.infer<typeof SetupStepStatusSchema>;

/** Core's steps, in order. Harness steps (PS-H) follow `harness` when the adapter has `setupSteps`. */
export const CORE_SETUP_STEPS = ["harness", "checks", "worktree"] as const;

/**
 * One step of the setup rail. A harness step's `step` is the adapter's id; its UI lives in
 * `web/src/features/harness/<id>/` and core shows only `title`. Adapter ids never reuse a core id.
 */
export const SetupStepSchema = z.union([
  z.object({
    owner: z.literal("core"),
    step: z.literal("harness"),
    status: z.enum(["todo", "done"]),
  }),
  z.object({
    owner: z.literal("core"),
    step: z.enum(["checks", "worktree"]),
    status: SetupStepStatusSchema,
  }),
  z.object({
    owner: z.literal("harness"),
    step: z.string().min(1),
    title: z.string().min(1),
    status: SetupStepStatusSchema,
  }),
]);
export type SetupStep = z.infer<typeof SetupStepSchema>;

/**
 * A value core found in the repo, with the file it came from (`justfile:8`, `pnpm-lock.yaml`).
 * `copyFile` names a file a new worktree could copy from the main checkout (PS-5).
 */
export const DetectedSetupValueSchema = z.object({
  field: z.enum(["test", "lint", "typecheck", "install", "copyFile"]),
  value: z.string().min(1),
  source: z.string().min(1),
});
export type DetectedSetupValue = z.infer<typeof DetectedSetupValueSchema>;

/**
 * The commands that test, lint and typecheck the project (PS-4). Nodes are told them. They are not
 * in pi-check's config, which holds only the rules for reusing a pass.
 */
export const CheckCommandsSchema = z.object({
  test: z.string().trim().min(1).optional(),
  lint: z.string().trim().min(1).optional(),
  typecheck: z.string().trim().min(1).optional(),
});
export type CheckCommands = z.infer<typeof CheckCommandsSchema>;

/** A path inside the repo, such as `packages/web/.env.local`. */
const RepoFileSchema = z
  .string()
  .trim()
  .min(1)
  .refine((path) => !/^[/~]|^[A-Za-z]:|\\|\0/.test(path), "use a path inside the repo")
  .refine(
    (path) => !path.split("/").some((part) => ["", ".", "..", ".git"].includes(part)),
    "use a path inside the repo",
  );

/**
 * How a new node worktree gets ready (PS-5). Secret files are copied only when listed here and
 * never shown in the file viewer.
 */
export const WorktreeSetupSchema = z.object({
  /** null: no install step. */
  install: z.string().trim().min(1).nullable(),
  /** Repo-relative paths copied from the main checkout. */
  copyFiles: z.array(RepoFileSchema),
});
export type WorktreeSetup = z.infer<typeof WorktreeSetupSchema>;

/**
 * A change the setup agent proposes on one field, shown on that field with Accept and Reject
 * (PS-1a): `Lint with just check`, `pnpm run lint` → `just check`, and why.
 */
export const SetupProposalSchema = z.object({
  id: z.string().min(1),
  /** The step whose field it changes, as in `SetupStep.step`. */
  step: z.string().min(1),
  /**
   * What it changes in that step. Core's: `test`, `lint`, `typecheck`, `install`, and `copyFile`,
   * which adds the file `to`. The server applies an accepted one. A harness step's fields are its
   * adapter's, and its web side carries them out.
   */
  field: z.string().min(1),
  title: z.string().min(1),
  from: z.string(),
  to: z.string(),
  why: z.string().min(1),
  status: z.enum(["pending", "accepted", "rejected"]),
});
export type SetupProposal = z.infer<typeof SetupProposalSchema>;

/**
 * `paused`: Finish later. The detected commands are saved for the steps not reached; files to copy
 * are not, as they can be secrets.
 * `imported`: came from the old store (C6) and was never set up here. The Canopy page offers setup
 * until it is started or dismissed (PS-7); dismissing it is `done` and changes nothing else.
 */
export const SetupPhaseSchema = z.enum(["setup", "paused", "imported", "done"]);
export type SetupPhase = z.infer<typeof SetupPhaseSchema>;

/**
 * `GET /projects/:id/setup`. `defaultHarness`, `checks` and `worktree` are the project's settings,
 * which Settings edits too (PS-6); `detected` carries what core proposes for them.
 */
export const ProjectSetupViewSchema = z.object({
  phase: SetupPhaseSchema,
  /** null until the first step picks it. */
  defaultHarness: HarnessIdSchema.nullable(),
  steps: z.array(SetupStepSchema).min(1),
  detected: z.array(DetectedSetupValueSchema),
  checks: CheckCommandsSchema,
  worktree: WorktreeSetupSchema,
  proposals: z.array(SetupProposalSchema),
});
export type ProjectSetupView = z.infer<typeof ProjectSetupViewSchema>;

/** `PUT /projects/:id/setup`: the fields it names change; the rest stay. */
export const PutProjectSetupRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    phase: SetupPhaseSchema.optional(),
    defaultHarness: HarnessIdSchema.optional(),
    steps: z
      .array(z.object({ step: z.string().min(1), status: SetupStepStatusSchema }))
      .refine((s) => !s.some((x) => x.step === "harness" && x.status === "skipped"), {
        message: "the default-harness step cannot be skipped",
      })
      .optional(),
    /** Replaces all three commands. */
    checks: CheckCommandsSchema.optional(),
    worktree: WorktreeSetupSchema.optional(),
    proposals: z
      .array(z.object({ id: z.string().min(1), decision: z.enum(["accept", "reject"]) }))
      .optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "requestId"), {
    message: "change at least one field",
  });
export type PutProjectSetupRequest = z.infer<typeof PutProjectSetupRequestSchema>;

/**
 * The setup agent's transcript streams on the sync `thread` topic under this id (PS-1a). It is not
 * a node of any tree.
 */
export function setupThreadId(projectId: ProjectId): string {
  return `setup:${projectId}`;
}

/** `POST /projects/:id/setup/messages`: the first one starts the setup agent. */
export const SendSetupMessageRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    text: z.string().trim().default(""),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).default([]),
    /** While the agent works. Default `steer`. */
    whenBusy: WhenBusySchema.default("steer"),
  })
  .refine((body) => body.text.length > 0 || body.images.length > 0, {
    message: "A message needs text or at least one image",
    path: ["text"],
  });
export type SendSetupMessageRequest = z.infer<typeof SendSetupMessageRequestSchema>;
