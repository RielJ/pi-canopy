/**
 * The inline extension every node session loads after the user's extensions (option1-rewrite.md,
 * "`canopy-node`"). It holds no canopy logic: it asks the server (`canopy.hook`) and the pushed
 * {@link NodePolicy}.
 *
 * - `cache_warming_decision` → stop: an idle node never sends warm requests (SP7).
 * - `before_agent_start` → the server's prompt text, drained inbox and active tools. The text is
 *   appended to `event.systemPrompt`, not to `sections`: `caveman-milk` and `superpowers` return a
 *   whole `systemPrompt`, which drops `sections` edits (SP11). Rebuilt from the event each run, so
 *   the prefix stays byte-stable and appends never stack.
 * - `tool_call` → `node-guard.ts`. An `ask` becomes the `approval` hook: the server opens an
 *   approval card and holds the call. Anything but an approval blocks it, a missing server too.
 *   Before a call that can write runs, the node's folders for temporary and shared files are made
 *   when they are gone; after it, their `.gitignore` is put back (`work-folders.ts`): a command can
 *   delete both.
 * - `tool_result` → on a run the server set `watchWrites`, the paths the call changed go to the
 *   `wrote` hook (`write-watch.ts`); its warning is appended to the result. Nothing is blocked.
 * - `turn_end` → the run aborts after `maxTurns` turns.
 *   It also applies the policy's hidden tools again, so a tool the server allowed mid-run
 *   (`request_tool`) reaches the run's next model request: pi fixes the next turn's tools
 *   before `turn_start`.
 * - `session_compact` → the server's coordination text, delivered with the next turn.
 *
 * `hook-calls.ts` says how long each hook waits, also over a server restart. A hook without a reply
 * changes nothing: the run goes ahead with pi's prompt.
 */
import type {
  ExtensionAPI,
  ExtensionContext,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import type { NodePolicy } from "@/features/protocol/messages";
import { type WorkFolder, workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import { ensureWorkFolder } from "./work-folder-disk";
import { callHook, type HookCall, type SendHook } from "./hook-calls";
import { checkToolCall } from "./node-guard";
import { inside } from "./temp-folders";
import { createWriteWatch, type ReadStatus } from "./write-watch";

export const DEFAULT_MAX_TURNS = 30;

export interface CanopyNodeOptions {
  cwd: string;
  /** The policy now in effect (`session.setPolicy` replaces it); none: calls go unchecked. */
  policy: () => NodePolicy | undefined;
  sendHook: SendHook;
  /** The worktree's git status, for the `wrote` hook; tests pass a fake. */
  status?: ReadStatus;
}

export function canopyNodeExtension(options: CanopyNodeOptions): InlineExtension {
  return { name: "canopy-node", factory: (pi) => register(pi, options) };
}

function register(pi: ExtensionAPI, options: CanopyNodeOptions): void {
  const hook = (call: HookCall, ctx: ExtensionContext) =>
    callHook(options.sendHook, call, { signal: ctx.signal });

  pi.on("cache_warming_decision", () => ({ action: "stop" }));

  /** Tools this extension took out of the active set and puts back once the policy allows them. */
  let hiddenByUs: readonly string[] = [];
  const applyHidden = () => {
    const hidden = new Set(options.policy()?.hiddenTools ?? []);
    const active = pi.getActiveTools();
    const next = [
      ...active.filter((name) => !hidden.has(name)),
      ...hiddenByUs.filter((name) => !hidden.has(name) && !active.includes(name)),
    ];
    hiddenByUs = [...new Set([...hiddenByUs, ...active])].filter((name) => hidden.has(name));
    if (next.length !== active.length || next.some((name, index) => active[index] !== name)) {
      pi.setActiveTools(next);
    }
  };

  const writes = createWriteWatch({
    cwd: options.cwd,
    ...(options.status === undefined ? {} : { status: options.status }),
  });
  /** Where the node may put files that are not the project's; none for a node that only reads. */
  const ownFolders = (): WorkFolder[] => {
    const policy = options.policy();
    if (policy?.writes !== true) return [];
    const { scratch, shared } = policy.folders ?? {};
    return [
      ...(scratch === undefined ? [] : [{ ...scratch, area: "tmp" as const }]),
      ...(shared?.name === undefined ? [] : [{ ...shared, area: "shared" as const }]),
    ];
  };
  /** A folder that cannot be made stops no call. */
  const keepOwnFolders = async (toolName: string, { create }: { create: boolean }) => {
    if (options.policy()?.readTools.includes(toolName) === true) return;
    for (const folder of ownFolders()) await ensureWorkFolder(folder, { create });
  };
  const isInOwnFolder = (path: string): boolean =>
    ownFolders().some((folder) => inside(workFolderPath(folder), resolve(options.cwd, path)));

  /** Set per run by the server's `before_agent_start` reply. */
  let watching = false;

  pi.on("before_agent_start", async (event, ctx) => {
    const reply = await hook({ hook: "before_agent_start" }, ctx);
    watching = reply?.watchWrites === true;
    writes.reset();
    if (reply?.activeTools !== undefined) pi.setActiveTools(reply.activeTools);
    applyHidden();
    if (reply === undefined) return undefined;
    return {
      ...(reply.systemPromptAppend
        ? { systemPrompt: event.systemPrompt + reply.systemPromptAppend }
        : {}),
      ...(reply.messages.length > 0
        ? {
            message: {
              customType: "canopy.inbox",
              content: reply.messages.join("\n\n"),
              display: true,
            },
          }
        : {}),
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    /** Runs once the call is let through, so a blocked call takes no status. */
    const watch = async () => {
      await keepOwnFolders(event.toolName, { create: true });
      if (!watching) return;
      await writes.before({
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        input: event.input,
      });
    };
    const policy = options.policy();
    if (policy === undefined) {
      await watch();
      return undefined;
    }
    const decision = await checkToolCall({
      policy,
      cwd: options.cwd,
      toolName: event.toolName,
      input: event.input,
    });
    if (decision.kind === "allowed") {
      await watch();
      return undefined;
    }
    if (decision.kind === "blocked") return { block: true, reason: decision.reason };
    const reply = await hook(
      {
        hook: "approval",
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        reason: decision.reason,
        ...(decision.readFolders === undefined ? {} : { readFolders: [...decision.readFolders] }),
        input: event.input,
      },
      ctx,
    );
    if (reply?.approved === true) {
      await watch();
      return undefined;
    }
    return { block: true, reason: reply?.blockReason ?? `${decision.reason}; not allowed` };
  });

  pi.on("tool_result", async (event, ctx) => {
    await keepOwnFolders(event.toolName, { create: false });
    if (!watching) return undefined;
    const changed = await writes.after({
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      input: event.input,
    });
    const paths = changed.filter((path) => !isInOwnFolder(path));
    if (paths.length === 0) return undefined;
    const reply = await hook({ hook: "wrote", toolCallId: event.toolCallId, paths }, ctx);
    if (!reply?.warning) return undefined;
    return { content: [...event.content, { type: "text", text: `\n\n${reply.warning}` }] };
  });

  let turns = 0;
  pi.on("agent_start", () => {
    turns = 0;
  });
  pi.on("turn_end", (_event, ctx) => {
    applyHidden();
    turns += 1;
    if (turns >= (options.policy()?.maxTurns ?? DEFAULT_MAX_TURNS)) ctx.abort();
  });

  pi.on("session_compact", async (event, ctx) => {
    const reply = await hook(
      { hook: "session_compact", summary: event.compactionEntry.summary },
      ctx,
    );
    if (!reply?.summaryAppend) return;
    pi.sendMessage(
      { customType: "canopy.compact", content: reply.summaryAppend, display: false },
      { deliverAs: "nextTurn" },
    );
  });
}
