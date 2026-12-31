/**
 * The host ↔ server contract (option1-rewrite.md, "Host ↔ server protocol"). JSON-RPC 2.0 over a
 * unix socket; both sides validate every payload with these schemas.
 *
 * The server imports this file as source (`@pi-canopy/host/protocol/messages`), so it uses
 * relative imports only: `@/` would resolve against the server (`bun lint` enforces this).
 */
import { WorkFolderPlace } from "@pi-canopy/shared/work-folders/work-folders";
import { z } from "zod";
import { DenyEntrySchema } from "./deny-defaults";

// ── Shared pieces ──────────────────────────────────────────────────────────

/**
 * `auto`: the system prompt lists the skill, unless it opts out itself. `manual`: only
 * `/skill:name` loads it. `off`: the session does not have it.
 */
export const SkillMode = z.enum(["off", "manual", "auto"]);
export const SkillModes = z.object({
  /** By skill name. */
  modes: z.record(z.string().min(1), SkillMode),
  /** The mode of every other skill. */
  otherwise: SkillMode,
});
export type SkillModes = z.infer<typeof SkillModes>;

/** The server's handle for a session: a node id (`pt_…`) or `terminal:<tabId>`. */
export const SessionKey = z.string().min(1);
/** Idempotency key for a mutating request; the host records it in the session file. */
export const RequestId = z.string().min(1);
export const HostClass = z.enum(["interactive", "tree"]);
export type HostClass = z.infer<typeof HostClass>;
export const ThinkingLevel = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type ThinkingLevel = z.infer<typeof ThinkingLevel>;
export const SessionRole = z.enum(["terminal", "node"]);

/**
 * Who else writes a session file: a `pi` in a terminal (found by process, it takes no lock) or a
 * canopy host (its proper-lockfile lock).
 */
export const SessionHolder = z.discriminatedUnion("by", [
  z.object({ by: z.literal("pi"), pid: z.int().positive() }),
  z.object({ by: z.literal("canopy") }),
]);

/** A blocking extension dialog. `dialogId` stays the same for as long as the dialog waits. */
export const DialogRequest = z.object({
  sessionKey: SessionKey,
  dialogId: z.string().min(1),
  kind: z.enum(["select", "confirm", "input", "editor", "custom"]),
  title: z.string(),
  message: z.string().optional(),
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
  prefill: z.string().optional(),
  timeoutMs: z.int().positive().optional(),
});
export type DialogRequest = z.infer<typeof DialogRequest>;
export type SessionHolder = z.infer<typeof SessionHolder>;

export const ModelRef = z.object({ provider: z.string().min(1), modelId: z.string().min(1) });
export type ModelRef = z.infer<typeof ModelRef>;

export const ExtensionSupport = z.object({
  /** Its entry file. */
  path: z.string().min(1),
  /** When the session began to load it, in ms. A file changed later may differ from this. */
  loadedAt: z.number(),
  level: z.enum(["supported", "partial", "unsupported"]),
  /** The calls that do nothing here, such as `registerShortcut(ctrl+k)`. */
  skipped: z.array(z.string()),
});
export type ExtensionSupport = z.infer<typeof ExtensionSupport>;

/** A model in a model list. `thinkingLevels` is what it supports, `["off"]` without reasoning. */
const ListedModel = ModelRef.extend({
  name: z.string().optional(),
  reasoning: z.boolean().default(false),
  contextWindow: z.int().positive().optional(),
  thinkingLevels: z.array(ThinkingLevel).min(1),
});

export const ImageInput = z.object({
  mimeType: z.string().regex(/^image\//),
  data: z.string().min(1),
});

/** A canopy tool the host exposes as a proxy `customTool`; its logic stays in the server. */
export const ToolDescriptor = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1),
  description: z.string().min(1),
  /** JSON Schema for the tool's parameters. */
  parameters: z.record(z.string(), z.unknown()),
  promptSnippet: z.string().optional(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptor>;

/**
 * What a node's tool calls may touch, pushed by the server (`canopy-node/node-guard.ts`). The host
 * checks every path- and command-bearing argument of every tool against it, not a fixed tool list.
 */
export const NodePolicy = z.object({
  /** The node's worktree. A write outside it asks the user; `.git` inside it is refused. */
  root: z.string().min(1),
  /**
   * False for nodes that only read (discuss, plan): every write is refused, and so is a command that
   * plainly changes files (`canopy-node/shell-writes`).
   */
  writes: z.boolean(),
  /**
   * What a refused write tells the node to do instead. Added within protocol 3: a host older than it
   * ignores the field.
   */
  writeRefusal: z.string().min(1).optional(),
  /** Folders outside `root` the node may read (granted outside reads). */
  readable: z.array(z.string().min(1)).default([]),
  /**
   * Files and folders no call may name, in a path argument or a command: canopy's own files and the
   * user's credentials. `readable` stays allowed inside them, and so does a `root` that lies in
   * one. Added within protocol 3: a host older than it ignores the field.
   */
  protected: z.array(z.string().min(1)).optional(),
  /**
   * The node's folders for its own files (shared's `work-folders.ts`). When this is set, the
   * machine's temp folders are open to reads, and a write there is refused with a pointer to
   * `scratch`. Added within protocol 3: a host older than it ignores the field, and without it temp folders are
   * like any other path outside `root`.
   */
  folders: z
    .object({
      /** For temporary files, inside `root`. Absent for a node that only reads. */
      scratch: WorkFolderPlace.optional(),
      /**
       * In the project folder, `checkout`, so it can lie outside `root`. Every node may read the
       * project folder. A node that writes may also write in the shared folder `name`, its own
       * tree's, and the project's code and notes (`canopy-node/project-writes.ts`).
       */
      shared: WorkFolderPlace.optional(),
    })
    .optional(),
  /**
   * Tools that only read; their paths check against `root` plus `readable`. `hand_over` and `reply`
   * are canopy's own: core copies the `files` they name and checks each one again.
   */
  readTools: z
    .array(z.string().min(1))
    .default([
      "read",
      "grep",
      "find",
      "ls",
      "ffgrep",
      "fffind",
      "read_ranges",
      "code_outline",
      "hand_over",
      "reply",
    ]),
  /** Shell-command rules (JavaScript regex source), checked in order; the first match wins. */
  commands: z
    .array(
      z.object({
        pattern: z.string().min(1).refine(isRegExp, "not a valid regular expression"),
        action: z.enum(["block", "ask"]),
        reason: z.string().min(1),
      }),
    )
    .default([]),
  /**
   * Git rules for a build node (`canopy-node/push-guard`): pushes are refused, and so
   * is leaving `nodeBranch` or moving `baseBranch`; remote and worktree changes ask. Unset: no git
   * rules beyond `commands`.
   */
  git: z
    .object({
      baseBranch: z.string().min(1).optional(),
      nodeBranch: z.string().min(1).optional(),
    })
    .optional(),
  /** Turns per run before the host aborts it. Unset: no limit. */
  maxTurns: z.int().positive().optional(),
  /**
   * Tools the model is not offered (such as `subagent` on a node that is not a HEAD), by name. The
   * host takes them out of the active set at the start of each run and refuses a call to one.
   */
  hiddenTools: z.array(z.string().min(1)).default([]),
});
export type NodePolicy = z.infer<typeof NodePolicy>;

function isRegExp(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

/**
 * JSON-RPC error codes a host returns, in the server-defined range (-32000 to -32099). The message
 * starts with the key (`locked: …`) so logs read without the table.
 */
export const HOST_ERROR = {
  /** Another canopy host holds the session file's write lock. */
  locked: -32010,
  /** No open session has this key. */
  unknownSession: -32011,
  /** This host already has a session open under this key. */
  alreadyOpen: -32012,
  /** The request needs a later slice (read-only opens, canopy tools). */
  unsupported: -32013,
  /** The requested model is not registered. */
  unknownModel: -32014,
  /** The host is draining (`host.drain`) and opens no new sessions. */
  draining: -32015,
} as const;

export const SessionStatus = z.enum(["opening", "idle", "running", "waiting", "closed", "error"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

/**
 * A pi `AgentSessionEvent`, passed through as-is (`type` plus its own fields). The live-doc
 * adapter (slice 11) owns the folding; the protocol only checks the envelope.
 */
export const PiEvent = z.looseObject({ type: z.string().min(1) });
export type PiEvent = z.infer<typeof PiEvent>;

export const SessionEvent = z.object({
  sessionKey: SessionKey,
  /** Monotonic per session, from 1, across the host's life. */
  seq: z.int().positive(),
  event: PiEvent,
});
export type SessionEvent = z.infer<typeof SessionEvent>;

const Empty = z.object({});
const Ok = z.object({ ok: z.literal(true) });

const SessionSummary = z.object({
  sessionKey: SessionKey,
  file: z.string().min(1),
  status: SessionStatus,
  lastSeq: z.int().nonnegative(),
});

const SessionRequest = z.object({ sessionKey: SessionKey, requestId: RequestId });

const MessageRequest = SessionRequest.extend({
  text: z.string(),
  images: z.array(ImageInput).optional(),
});

/**
 * `session.prompt`: starts a turn on an idle session. On a busy one, `whenBusy` queues the text as
 * a steer or follow-up instead; without it a busy session refuses the prompt.
 */
const PromptRequest = MessageRequest.extend({
  whenBusy: z.enum(["steer", "followUp"]).optional(),
});

const ContentBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), mimeType: z.string(), data: z.string() }),
]);

// ── Method table ───────────────────────────────────────────────────────────

/** A request: the caller waits for a validated result. */
interface RequestSpec<P extends z.ZodType, R extends z.ZodType> {
  kind: "request";
  params: P;
  result: R;
}
/** A notification: no reply. */
interface NotificationSpec<P extends z.ZodType> {
  kind: "notification";
  params: P;
}

function request<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
): RequestSpec<P, R> {
  return { kind: "request", params, result };
}
function notification<P extends z.ZodType>(params: P): NotificationSpec<P> {
  return { kind: "notification", params };
}

/**
 * A live `pi --mode json` process a session started: a `plan_multi` planner, a review, a headless
 * subagent (option1-rewrite.md S42a). `sessionFile` is its `--session` argument, which points
 * into its run dir (`<PI_MULTI_RUNS_DIR>/<runId>/<member>.session.jsonl`).
 */
export const PiChild = z.object({ pid: z.int().positive(), sessionFile: z.string().optional() });
export type PiChild = z.infer<typeof PiChild>;

/** A `bash` command that runs now, also one whose call was answered before it ended. */
const RunningCommand = z.object({ ageMs: z.number().nonnegative() });

/** Methods the server calls on a host. */
export const ServerToHost = {
  "host.hello": request(
    z.object({ protocolVersion: z.int().positive(), serverPid: z.int().positive() }),
    z.object({
      hostId: z.string().min(1),
      hostClass: HostClass,
      protocolVersion: z.int().positive(),
      pid: z.int().positive(),
      pi: z.object({
        version: z.string().min(1),
        source: z.enum(["installed", "bundled"]),
        note: z.string().optional(),
        extensionCachePatched: z.boolean(),
      }),
      draining: z.boolean(),
      sessions: z.array(SessionSummary),
    }),
  ),
  "session.open": request(
    SessionRequest.extend({
      role: SessionRole,
      cwd: z.string().min(1),
      /** Existing session file to resume; omit to create one in `sessionDir`. */
      file: z.string().min(1).optional(),
      /**
       * Copy this session file into a new session and open that ("Fork into new tab"). The source
       * is only read, so another writer may hold it. Excludes `file`.
       */
      forkFrom: z.string().min(1).optional(),
      /**
       * With `forkFrom`: the fork ends with this pi entry; omit for the source's newest entry.
       * Setting it (or `reuseSessionId`) writes the fork in canopy's way (`sessions/fork.ts`):
       * only the path to the leaf, into `sessionDir`, which is then required.
       */
      forkLeaf: z.string().min(1).optional(),
      /** With `forkFrom`: keep the source's pi session id, so Codex's prompt cache carries over (SP2). */
      reuseSessionId: z.boolean().optional(),
      /**
       * Refuse `file` while a `pi` in a terminal writes it (found by process: pi takes no lock).
       * Set for files the caller did not create; the check can misjudge a file another canopy
       * session wrote after that `pi` started.
       */
      checkTerminalPi: z.boolean().default(false),
      sessionDir: z.string().min(1).optional(),
      /** Open without taking the write lock: no prompts, events only from the file. */
      readOnly: z.boolean().default(false),
      model: ModelRef.optional(),
      thinking: ThinkingLevel.optional(),
      /** Active tool names; omit for pi's defaults plus every extension tool. */
      activeTools: z.array(z.string().min(1)).optional(),
      canopyTools: z.array(ToolDescriptor).default([]),
      /** Node sessions only; without one, a node's tool calls go unchecked. */
      policy: NodePolicy.optional(),
      /** Extensions to leave out (Settings' deny-list); omit for the role's default list. */
      deny: z.array(DenyEntrySchema).optional(),
      /**
       * How the agent gets each skill (Settings); omit to load skills as pi does. Added within
       * protocol 3: a host older than it ignores the field.
       */
      skills: SkillModes.optional(),
    }),
    z.object({
      file: z.string().min(1),
      piSessionId: z.string().min(1),
      lastSeq: z.int().nonnegative(),
      /** The model and thinking level the session opened with (the file's, else pi's default). */
      current: z.object({ model: ModelRef.optional(), thinking: ThinkingLevel }),
      /** Extension load errors (`ELOCKED` already retried); shown in Settings, never fatal. */
      warnings: z.array(z.string()),
    }),
  ),
  /** For Settings: the host's resident memory. */
  "host.stats": request(z.object({}), z.object({ rssBytes: z.int().nonnegative() })),
  /**
   * `handled`: an extension took the message (a slash command, an input hook) and pi sent nothing to
   * the model for it. A run the extension starts itself streams like any other.
   */
  "session.prompt": request(PromptRequest, Ok.extend({ handled: z.boolean().optional() })),
  "session.steer": request(MessageRequest, Ok),
  "session.followUp": request(MessageRequest, Ok),
  "session.hasRequest": request(SessionRequest, z.object({ found: z.boolean() })),
  "session.abort": request(z.object({ sessionKey: SessionKey }), Ok),
  /** Ends the shell commands the session left running, and waits for that. */
  "session.endCommands": request(z.object({ sessionKey: SessionKey }), Ok),
  "session.close": request(SessionRequest, Ok),
  "session.setTools": request(
    z.object({
      sessionKey: SessionKey,
      activeTools: z.array(z.string().min(1)),
      canopyTools: z.array(ToolDescriptor).optional(),
    }),
    Ok,
  ),
  "session.setPolicy": request(z.object({ sessionKey: SessionKey, policy: NodePolicy }), Ok),
  /**
   * pi clamps the thinking level to the new model; `thinking` is the level now in effect. `null`
   * is pi's default model. A host from before `null` answers it with InvalidParams.
   */
  "session.setModel": request(
    z.object({ sessionKey: SessionKey, model: ModelRef.nullable() }),
    z.object({ thinking: ThinkingLevel }),
  ),
  /**
   * The result's `level` is the requested level clamped to what the model supports. `null` is pi's
   * default for the session's model; an older host answers it with InvalidParams.
   */
  "session.setThinking": request(
    z.object({ sessionKey: SessionKey, level: ThinkingLevel.nullable() }),
    z.object({ level: ThinkingLevel }),
  ),
  /** pi's RPC `get_commands`: extension commands, prompt templates, then skills as `skill:<name>`. */
  "session.commands": request(
    z.object({ sessionKey: SessionKey }),
    z.object({
      commands: z.array(
        z.object({
          name: z.string().min(1),
          description: z.string().optional(),
          source: z.enum(["extension", "prompt", "skill"]),
        }),
      ),
    }),
  ),
  "session.replay": request(
    z.object({ sessionKey: SessionKey, sinceSeq: z.int().nonnegative() }),
    z.object({
      events: z.array(SessionEvent),
      /** Set when the ring buffer already dropped part of the range: rebuild from the file. */
      gap: z.object({ fromSeq: z.int().positive(), toSeq: z.int().positive() }).optional(),
      /** The session's status now; a server reattaching after a restart starts from it. */
      status: SessionStatus.optional(),
      /** A compaction runs now: `compaction_end` follows. Absent from hosts of older releases. */
      compacting: z.boolean().optional(),
      /** The session's live pi children now, like the last `session.children`. */
      children: z.array(PiChild).optional(),
      /**
       * The `bash` commands that run now, also those whose call was answered before they ended.
       * Absent from hosts of older releases.
       */
      commands: z.array(RunningCommand).optional(),
      /**
       * The host sends `session.runningCommands` when `commands` changes. Hosts of older releases do
       * not, so what they list here goes stale.
       */
      announcesCommands: z.boolean().optional(),
      /** The dialogs that wait for an answer now. Absent from hosts of older releases. */
      dialogs: z.array(DialogRequest).optional(),
    }),
  ),
  "session.compact": request(SessionRequest.extend({ instructions: z.string().optional() }), Ok),
  "sessions.list": request(
    z.object({
      cwd: z.string().min(1),
      /** Omit for pi's own folder for `cwd`, where `pi` in a terminal saves. */
      sessionDir: z.string().min(1).optional(),
    }),
    z.object({
      sessions: z.array(
        z.object({
          file: z.string().min(1),
          piSessionId: z.string().min(1),
          cwd: z.string(),
          name: z.string().optional(),
          firstMessage: z.string(),
          messageCount: z.int().nonnegative(),
          modifiedAt: z.string(),
          /**
           * Set while another writer has the file; opening it then fails `locked` with
           * `{ holder }` as the error data.
           */
          busy: SessionHolder.optional(),
        }),
      ),
    }),
  ),
  "dialog.answer": request(
    z.object({ dialogId: z.string().min(1), answer: z.unknown() }),
    z.object({ delivered: z.boolean() }),
  ),
  /**
   * The models with auth configured, as the session sees them: providers that extensions register
   * exist only inside a session. `thinkingLevels` is what the model supports, `["off"]` without
   * reasoning.
   */
  "models.list": request(
    z.object({ sessionKey: SessionKey }),
    z.object({
      models: z.array(ListedModel),
      /** The session's model and level now. */
      current: z.object({ model: ModelRef.optional(), thinking: ThinkingLevel }),
    }),
  ),
  /**
   * The models with auth a new session in `cwd` could use, with no session open: the host loads the
   * folder's extensions minus `deny` (default: its node list), and unloads them again. A host from
   * before this request answers `MethodNotFound`.
   */
  "models.forFolder": request(
    z.object({ cwd: z.string().min(1), deny: z.array(DenyEntrySchema).optional() }),
    z.object({ models: z.array(ListedModel), warnings: z.array(z.string()).default([]) }),
  ),
  /**
   * How much of each extension the open sessions loaded works here; loads nothing. An extension two
   * sessions loaded is listed twice. A host from before this request answers `MethodNotFound`.
   */
  "extensions.support": request(Empty, z.object({ extensions: z.array(ExtensionSupport) })),
  "host.drain": request(Empty, Ok),
  "host.shutdown": request(z.object({ graceful: z.boolean() }), Ok),
} as const;

/** Methods a host calls on the server. */
export const HostToServer = {
  "session.event": notification(SessionEvent),
  "session.status": notification(
    z.object({ sessionKey: SessionKey, status: SessionStatus, detail: z.string().optional() }),
  ),
  /** The session's live pi children changed; the full list each time. */
  "session.children": notification(
    z.object({ sessionKey: SessionKey, children: z.array(PiChild) }),
  ),
  /** A `bash` command of the session started or ended; the full list each time. */
  "session.runningCommands": notification(
    z.object({ sessionKey: SessionKey, commands: z.array(RunningCommand) }),
  ),
  /** Fire-and-forget extension UI (`notify`, `setStatus`, widgets); the server may drop it. */
  "session.ui": notification(
    z.object({ sessionKey: SessionKey, method: z.string().min(1), args: z.array(z.unknown()) }),
  ),
  /** A blocking extension dialog. Resolves with the answer, or `null` when the hold times out. */
  "dialog.request": request(DialogRequest, z.object({ answer: z.unknown() })),
  "canopy.tool": request(
    z.object({
      sessionKey: SessionKey,
      toolCallId: z.string().min(1),
      name: z.string().min(1),
      args: z.unknown(),
    }),
    z.object({
      content: z.array(ContentBlock),
      details: z.unknown().optional(),
      isError: z.boolean().default(false),
    }),
  ),
  "canopy.hook": request(
    z.discriminatedUnion("hook", [
      z.object({ sessionKey: SessionKey, hook: z.literal("before_agent_start") }),
      z.object({
        sessionKey: SessionKey,
        hook: z.literal("session_compact"),
        summary: z.string(),
      }),
      /**
       * The guard asks before a call (`node-guard.ts`). The server opens an approval card and holds
       * the call until the user answers or the hold ends; the call runs only on `approved: true`.
       */
      z.object({
        sessionKey: SessionKey,
        hook: z.literal("approval"),
        toolName: z.string().min(1),
        toolCallId: z.string().min(1),
        /** Why the guard asks, for the user. */
        reason: z.string(),
        /** Only for a read outside the worktree: the folders the user can allow for good. */
        readFolders: z.array(z.string().min(1)).optional(),
        input: z.unknown(),
      }),
      /**
       * A tool call changed these repository paths (slice 35b): a `write` or `edit` names its path,
       * a `bash` call reports what `git status` shows changed. Sent only on a run whose
       * `before_agent_start` reply set `watchWrites`. The server warns on writes into other nodes'
       * `owns`; it never blocks.
       */
      z.object({
        sessionKey: SessionKey,
        hook: z.literal("wrote"),
        toolCallId: z.string().min(1),
        paths: z.array(z.string().min(1)).min(1),
      }),
      /** A command of the run starts or stops waiting for other work on this machine to end. */
      z.object({ sessionKey: SessionKey, hook: z.literal("queue"), isWaiting: z.boolean() }),
    ]),
    z.object({
      /** Appended to the system prompt this run (before_agent_start). */
      systemPromptAppend: z.string().optional(),
      /** Delivered as user-visible custom messages before the prompt (drained inbox). */
      messages: z.array(z.string()).default([]),
      activeTools: z.array(z.string().min(1)).optional(),
      /** Appended after pi-vcc's summary (session_compact). */
      summaryAppend: z.string().optional(),
      /** The user allowed the call (approval). Anything but `true` blocks it. */
      approved: z.boolean().optional(),
      /** What the model reads for a blocked call (approval). */
      blockReason: z.string().optional(),
      /**
       * Report each call's changed paths this run with the `wrote` hook (before_agent_start). Set
       * when other live nodes in the tree own paths.
       */
      watchWrites: z.boolean().optional(),
      /** Appended to the tool result the model reads (wrote). */
      warning: z.string().optional(),
    }),
  ),
} as const;

export type MethodTable = Record<
  string,
  RequestSpec<z.ZodType, z.ZodType> | NotificationSpec<z.ZodType>
>;

export type RequestMethods<T extends MethodTable> = {
  [K in keyof T]: T[K] extends { kind: "request" } ? K : never;
}[keyof T] &
  string;
export type NotificationMethods<T extends MethodTable> = {
  [K in keyof T]: T[K] extends { kind: "notification" } ? K : never;
}[keyof T] &
  string;

/** What a caller passes (defaults optional). */
export type ParamsIn<T extends MethodTable, M extends keyof T> = z.input<T[M]["params"]>;
/** What a handler receives (defaults filled). */
export type ParamsOut<T extends MethodTable, M extends keyof T> = z.output<T[M]["params"]>;
export type ResultIn<T extends MethodTable, M extends keyof T> =
  T[M] extends RequestSpec<z.ZodType, infer R> ? z.input<R> : never;
export type ResultOut<T extends MethodTable, M extends keyof T> =
  T[M] extends RequestSpec<z.ZodType, infer R> ? z.output<R> : never;
