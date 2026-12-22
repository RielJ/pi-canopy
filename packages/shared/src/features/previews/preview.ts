import { z } from "zod";
import { RequestIdSchema } from "../route";

/**
 * Previews (`.pi/plans/preview-spec.md`): a project's long-running app commands, such as
 * `pnpm dev`, started for one thread behind an authenticated proxy that Tailscale Serve publishes,
 * so the owner can open the thread's app on the Mac and the phone.
 */

/** The placeholder a preview command gets the app's port through, e.g. `pnpm dev --port {port}`. */
export const PREVIEW_PORT_PLACEHOLDER = "{port}";

/** At most this many preview commands per project. */
export const MAX_PREVIEW_COMMANDS = 5;

/** A short label: letters, digits, `-`, `_`, `.` and spaces. It names the preview in the UI. */
export const PreviewNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\w.\- ]+$/, "Use letters, digits, spaces, '-', '_' or '.'");

/** A repo-relative folder; no `..` segment and no leading `/`. Absent or empty: the repo root. */
export const PreviewCwdSchema = z
  .string()
  .trim()
  .max(200)
  .refine((cwd) => !cwd.startsWith("/") && !cwd.startsWith("\\"), "Use a folder inside the repo")
  .refine((cwd) => !cwd.split(/[\\/]/).includes(".."), "Use a folder inside the repo");

/** One entry of project settings `previews`. */
export const PreviewCommandSchema = z.object({
  name: PreviewNameSchema,
  /** A shell command. `{port}` becomes the app's port; `PORT` and `HOST` are set as well. */
  command: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine((command) => !command.includes("\0"), "A command cannot contain a NUL byte"),
  cwd: PreviewCwdSchema.optional(),
});
export type PreviewCommand = z.infer<typeof PreviewCommandSchema>;

/** Project settings `previews`: names are unique, compared without case. */
export const PreviewCommandsSchema = z
  .array(PreviewCommandSchema)
  .max(MAX_PREVIEW_COMMANDS)
  .refine(
    (commands) => new Set(commands.map((each) => each.name.toLowerCase())).size === commands.length,
    "Each preview needs its own name",
  );

/**
 * - `preparing`: the scratch worktree and its dependencies are being set up.
 * - `starting`: the command runs; its port does not answer yet.
 * - `ready`: the port answers; the URL works.
 * - `failed`: the command exited non-zero, never answered, or could not start.
 * - `stopped`: stopped by the owner, by idling, or the command exited 0.
 */
export const PreviewStateSchema = z.enum(["preparing", "starting", "ready", "failed", "stopped"]);
export type PreviewState = z.infer<typeof PreviewStateSchema>;

/** Where the command runs. */
export const PreviewSourceSchema = z.discriminatedUnion("kind", [
  /** The thread's own live worktree (a building node): edits show up as they are made. */
  z.object({ kind: z.literal("worktree"), path: z.string() }),
  /** A scratch worktree at `commit`; `behind` commits newer ones exist (Refresh moves to them). */
  z.object({
    kind: z.literal("commit"),
    commit: z.string(),
    behind: z.int().min(0),
  }),
]);
export type PreviewSource = z.infer<typeof PreviewSourceSchema>;

export const PreviewExitSchema = z.object({
  code: z.int().nullable(),
  signal: z.string().nullable(),
});
export type PreviewExit = z.infer<typeof PreviewExitSchema>;

/** A running preview. */
export const PreviewViewSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  name: PreviewNameSchema,
  command: z.string(),
  state: PreviewStateSchema,
  /** Null while `preparing`. */
  source: PreviewSourceSchema.nullable(),
  /** The tailnet URL (`https://<host>:<port>/`); null without Tailscale Serve. */
  url: z.string().nullable(),
  /** The proxy on this machine (`http://127.0.0.1:<port>/`). */
  localUrl: z.string(),
  startedAt: z.number(),
  exit: PreviewExitSchema.nullable(),
  /** Why it failed, in one line; null otherwise. */
  error: z.string().nullable(),
});
export type PreviewView = z.infer<typeof PreviewViewSchema>;

/** `GET /threads/:id/previews`. Empty `entries` when the thread has no repo. */
export const ThreadPreviewsResponseSchema = z.object({
  /** The project's preview commands. */
  entries: z.array(PreviewCommandSchema),
  /** This thread's previews, newest first; stopped ones stay until the next start or restart. */
  previews: z.array(PreviewViewSchema),
  /** False when the thread has nothing to run in (no repo). */
  available: z.boolean(),
});
export type ThreadPreviewsResponse = z.infer<typeof ThreadPreviewsResponseSchema>;

export const PreviewParamsSchema = z.object({ previewId: z.string().min(1) });
export type PreviewParams = z.infer<typeof PreviewParamsSchema>;

/** The last 500 lines of stdout and stderr, oldest first, as plain text without ANSI codes. */
export const PreviewLogResponseSchema = z.object({ lines: z.array(z.string()) });
export type PreviewLogResponse = z.infer<typeof PreviewLogResponseSchema>;

/** `POST /threads/:id/previews`: starts the project preview command called `name`. */
export const StartPreviewRequestSchema = z.object({
  requestId: RequestIdSchema,
  name: PreviewNameSchema,
});
export type StartPreviewRequest = z.infer<typeof StartPreviewRequestSchema>;
