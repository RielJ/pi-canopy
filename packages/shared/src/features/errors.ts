import { z } from "zod";
import { CapabilitySchema } from "./harness";
import { INSTALL_OUTPUT_TAIL_MAX } from "./installs/install";
import { LiveThreadRefSchema } from "./projects/project";

/** The most candidates an `ambiguous` file error lists. */
export const FILE_AMBIGUOUS_CANDIDATES_MAX = 20;

/** Every `code` a non-2xx body carries. */
export const ApiErrorCodeSchema = z.enum([
  "bad_request",
  "unauthorized",
  "not_found",
  "conflict",
  "cycle",
  "repo_invalid",
  /** 409: a send would start a branch whose dependencies are not Done. */
  "waiting_on_sibling",
  /** 400: a file path escapes the thread's directory or names a protected path. */
  "invalid",
  /** 409: a file path's suffix matches more than one file; see `candidates`. */
  "ambiguous",
  /** 403: the file viewer hides a secret file (`.env`, `*.pem`, `*.key`, …). */
  "secret",
  /** 409: the plan was launched already, or an edit, discard or restore came after Launch. */
  "plan_launched",
  /** 409: a project delete while the project has live work; see `liveThreads`. */
  "project_busy",
  /** 502: an install, update or uninstall step failed; see `outputTail`. */
  "install_failed",
  /** 502: skills.sh or the npm registry failed or sent a response that does not parse. */
  "catalog_unavailable",
  /** 409: closing a tree while a thread of it runs or waits; see `liveThreads`. */
  "tree_busy",
  /** 409: another live thread has taken the task. */
  "task_taken",
  /** 409: delete refused, the task was taken or another task waits on it. */
  "task_referenced",
  /** 409: a server update while one builds or restarts. */
  "update_running",
  /** 409: a server update outside a supervised production release. */
  "update_unavailable",
  /** 409: the thread belongs to an archived tree, which takes no more changes. */
  "read_only",
  /** 503: the tree's harness is not installed or not running; the message carries its fix hint. */
  "harness_unavailable",
  /** 501: a deferred route, designed and schematized but not built yet. */
  "not_built",
  /** 409: the tree's harness lacks the capability; see `details.capability`. */
  "unsupported",
  /** 403: only the machine canopy runs on may do this (allow another device's shells). */
  "local_only",
  /** 403: this device may not open shells. */
  "shells_off",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

/** Body of every non-2xx response. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string(),
    /** `ambiguous` only: the matching repo-relative paths. */
    candidates: z.array(z.string()).max(FILE_AMBIGUOUS_CANDIDATES_MAX).optional(),
    /** `project_busy` and `tree_busy` only: the threads that block the removal or the close. */
    liveThreads: z.array(LiveThreadRefSchema).optional(),
    /** `install_failed` only: the last lines of install output. */
    outputTail: z.array(z.string()).max(INSTALL_OUTPUT_TAIL_MAX).optional(),
    /**
     * Structured facts behind the message; `files`: repo-relative paths still unmerged;
     * `capability`: the one an `unsupported` error names.
     */
    details: z
      .object({ files: z.array(z.string()).optional(), capability: CapabilitySchema.optional() })
      .optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
