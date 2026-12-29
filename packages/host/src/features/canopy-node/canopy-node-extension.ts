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
 *   A heavy command then waits for the machine's slots, and one that clashes with others for its
 *   turn (`machine-load/`). `machine-text.ts` tells the node so, also when the server is gone.
 *   Commands that other extensions run themselves can wait too (`extension-commands.ts`).
 * - `tool_result` → on a run the server set `watchWrites`, the paths the call changed go to the
 *   `wrote` hook (`write-watch.ts`); its warning is appended to the result. Nothing is blocked.
 * - `turn_end` → the run aborts after `maxTurns` turns, when the policy sets it.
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
import { type ShellCall, takeTurns } from "@/features/machine-load/clashing-commands";
import { loadOf } from "@/features/machine-load/heavy-commands";
import type { MachineSlots } from "@/features/machine-load/machine-slots";
import { answerCommands } from "@/features/machine-load/extension-commands";
import {
  commandRefusal,
  MACHINE_TEXT,
  refusal,
  waitNote,
} from "@/features/machine-load/machine-text";
import { NodeLoad } from "@/features/machine-load/node-load";
import { callHook, type HookCall, type SendHook } from "./hook-calls";
import { checkToolCall } from "./node-guard";
import { inside } from "./temp-folders";
import { createWriteWatch, type ReadStatus } from "./write-watch";

export interface CanopyNodeOptions {
  cwd: string;
  /** The policy now in effect (`session.setPolicy` replaces it); none: calls go unchecked. */
  policy: () => NodePolicy | undefined;
  sendHook: SendHook;
  /** Limits heavy and clashing commands across the machine; none: every command runs at once. */
  machine?: { slots: MachineSlots; piCheck: string; sessionKey: string };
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

  const { machine } = options;
  // Without a run's signal: the end of a wait is told also when the run was stopped.
  const onQueue = (isWaiting: boolean) =>
    void callHook(options.sendHook, { hook: "queue", isWaiting }, { signal: undefined });
  const load = machine === undefined ? undefined : new NodeLoad({ slots: machine.slots, onQueue });
  if (load !== undefined) answerCommands(pi.events, load);
  const waitNotes = new Map<string, string>();
  /**
   * The last step before a call runs: changes a `bash` call's input in place, as pi expects.
   * Answers why the call must not run, if so.
   */
  const limitLoad = async (
    event: { toolCallId: string; toolName: string; input: Record<string, unknown> },
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> => {
    if (machine === undefined || load === undefined) return undefined;
    const { command, timeout } = event.input;
    const isShell = event.toolName === "bash" && typeof command === "string";
    // The user's `check` tool runs the project's type checks, linters and tests.
    const checkLoad = event.toolName === "check" ? "full" : undefined;
    const heavy = isShell ? loadOf(command) : checkLoad;
    if (heavy !== undefined) {
      const never = isShell ? commandRefusal(command) : undefined;
      if (never !== undefined) return never;
      const waited = await load.start(event.toolCallId, heavy, signal);
      const refused = refusal(waited);
      if (refused !== undefined) return refused;
      const note = waitNote(heavy, waited);
      if (note !== undefined) waitNotes.set(event.toolCallId, note);
    }
    if (!isShell) return undefined;
    const call: ShellCall = {
      command,
      ...(typeof timeout === "number" ? { timeout } : {}),
    };
    const next =
      (await takeTurns(call, {
        piCheck: machine.piCheck,
        cwd: options.cwd,
        sessionKey: machine.sessionKey,
      })) ?? call;
    event.input["command"] = await load.tracked(event.toolCallId, next.command);
    if (next.timeout !== undefined) event.input["timeout"] = next.timeout;
    return undefined;
  };
  // Also ends calls that were stopped or blocked before they ran, which have no `tool_result`.
  pi.on("tool_execution_end", async (event) => {
    waitNotes.delete(event.toolCallId);
    await load?.end(event.toolCallId);
  });
  pi.on("session_shutdown", () => load?.close());

  /** Set per run by the server's `before_agent_start` reply. */
  let watching = false;

  pi.on("before_agent_start", async (event, ctx) => {
    const reply = await hook({ hook: "before_agent_start" }, ctx);
    watching = reply?.watchWrites === true;
    writes.reset();
    if (reply?.activeTools !== undefined) pi.setActiveTools(reply.activeTools);
    applyHidden();
    const append = (machine === undefined ? "" : MACHINE_TEXT) + (reply?.systemPromptAppend ?? "");
    if (reply === undefined && append === "") return undefined;
    return {
      ...(append === "" ? {} : { systemPrompt: event.systemPrompt + append }),
      ...(reply !== undefined && reply.messages.length > 0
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
    const letThrough = async () => {
      const refused = await limitLoad(event, ctx.signal);
      if (refused !== undefined) return { block: true, reason: refused };
      await keepOwnFolders(event.toolName, { create: true });
      if (!watching) return undefined;
      await writes.before({
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        input: event.input,
      });
      return undefined;
    };
    const policy = options.policy();
    if (policy === undefined) return letThrough();
    const decision = await checkToolCall({
      policy,
      cwd: options.cwd,
      toolName: event.toolName,
      input: event.input,
    });
    if (decision.kind === "allowed") return letThrough();
    if (decision.kind === "blocked") return { block: true, reason: decision.reason };
    const ask = () =>
      hook(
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
    const reply = await (load === undefined ? ask() : load.idle(ctx.signal, ask));
    if (reply?.approved === true) return letThrough();
    return { block: true, reason: reply?.blockReason ?? `${decision.reason}; not allowed` };
  });

  pi.on("tool_result", async (event, ctx) => {
    await keepOwnFolders(event.toolName, { create: false });
    const notes: string[] = [];
    const waited = waitNotes.get(event.toolCallId);
    if (waited !== undefined) notes.push(waited);
    const warning = await writeWarning(event, ctx);
    if (warning) notes.push(warning);
    if (notes.length === 0) return undefined;
    return {
      content: [...event.content, { type: "text", text: `\n\n${notes.join("\n\n")}` }],
    };
  });

  const writeWarning = async (
    event: { toolCallId: string; toolName: string; input: Record<string, unknown> },
    ctx: ExtensionContext,
  ): Promise<string | undefined> => {
    if (!watching) return undefined;
    const changed = await writes.after({
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      input: event.input,
    });
    const paths = changed.filter((path) => !isInOwnFolder(path));
    if (paths.length === 0) return undefined;
    const reply = await hook({ hook: "wrote", toolCallId: event.toolCallId, paths }, ctx);
    return reply?.warning;
  };

  let turns = 0;
  pi.on("agent_start", () => {
    turns = 0;
  });
  pi.on("turn_end", (_event, ctx) => {
    applyHidden();
    turns += 1;
    const maxTurns = options.policy()?.maxTurns;
    if (maxTurns !== undefined && turns >= maxTurns) ctx.abort();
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
