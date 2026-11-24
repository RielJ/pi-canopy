import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { FileLink } from "@/features/files/file-link";
import { useFileViewer } from "@/features/files/file-viewer-context";
import type { FileRef } from "@/features/files/parse-file-ref";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, CircleDashedIcon } from "lucide-react";
import { InlineImages } from "./inline-images";
import { useToolSlotDroppedLines, useToolSlotOutput, useToolSlotStatus } from "../thread-context";
import {
  formatCount,
  toolResultImages,
  toolResultText,
  type ToolCallPart,
  type ToolResultMessage,
} from "../transcript/transcript-model";

/**
 * Where a call stands. `exited` is a shell command that finished with an exit code (the `run`
 * tool's `details.exitCode`); `done` and `error` are every other finished call.
 */
export type ToolState =
  | { readonly kind: "running" }
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "done" }
  | { readonly kind: "error" }
  | { readonly kind: "unanswered" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The exit code a shell tool put in its result's `details`, when it has one. */
function exitCodeOf(result: ToolResultMessage): number | undefined {
  const details: unknown = result.details;
  if (!isRecord(details)) return undefined;
  const code = details["exitCode"];
  return typeof code === "number" ? code : undefined;
}

export function toolState(
  result: ToolResultMessage | undefined,
  slotStatus: string | undefined,
): ToolState {
  if (result === undefined) {
    return slotStatus !== undefined && slotStatus !== "done"
      ? { kind: "running" }
      : { kind: "unanswered" };
  }
  const exitCode = exitCodeOf(result);
  if (exitCode !== undefined) return { kind: "exited", exitCode };
  return { kind: result.isError ? "error" : "done" };
}

function isFailure(state: ToolState): boolean {
  return state.kind === "error" || (state.kind === "exited" && state.exitCode !== 0);
}

function stateLabel(state: ToolState): string {
  switch (state.kind) {
    case "running":
      return "Running";
    case "exited":
      return `exit ${state.exitCode}`;
    case "done":
      return "Done";
    case "error":
      return "Error";
    case "unanswered":
      return "No result";
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function StateIcon({ state }: { state: ToolState }) {
  if (state.kind === "running") return <Spinner className="size-3.5" />;
  if (state.kind === "unanswered") {
    return <CircleDashedIcon aria-hidden className="size-3.5" />;
  }
  return isFailure(state) ? (
    <CircleAlertIcon aria-hidden className="size-3.5" />
  ) : (
    <CheckIcon aria-hidden className="size-3.5" />
  );
}

/** Tools whose call is a shell command: the block reads `$ <command>`. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "run"]);

/** Quotes an argv word that a shell would split or expand. */
function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * The command line a shell tool ran: `bash`'s `command` string, or `run`'s `argv` joined the way a
 * shell would read it. Undefined for any other tool or shape.
 */
export function shellCommand(call: ToolCallPart): string | undefined {
  if (!SHELL_TOOLS.has(call.name)) return undefined;
  const { command, argv } = call.arguments;
  if (typeof command === "string") return command;
  if (Array.isArray(argv) && argv.every((word) => typeof word === "string")) {
    return argv.map(shellWord).join(" ");
  }
  return undefined;
}

/** The first string argument on one line (a command, a path, a query): enough to tell calls apart. */
export function summarizeArguments(args: Readonly<Record<string, unknown>>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  if (typeof first !== "string") return "";
  const line = first.replaceAll(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Tools whose `path` argument names one file (spec W10.7): the path opens the file viewer. */
const FILE_TOOLS: ReadonlySet<string> = new Set(["read", "edit", "write"]);

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/**
 * The file a read, edit or write call names, with the lines a read's 1-based `offset` and `limit`
 * cover. Undefined for any other tool or shape.
 */
function toolFileRef(call: ToolCallPart): FileRef | undefined {
  if (!FILE_TOOLS.has(call.name)) return undefined;
  const { path, file_path: filePath } = call.arguments;
  const target = typeof path === "string" ? path : filePath;
  if (typeof target !== "string" || target.trim() === "") return undefined;
  const start = positiveInteger(call.arguments["offset"]);
  if (call.name !== "read" || start === undefined) return { path: target };
  const limit = positiveInteger(call.arguments["limit"]);
  return { path: target, lines: { start, end: limit === undefined ? start : start + limit - 1 } };
}

/** Monospace output: a fixed maximum height, scrolling inside. */
const OUTPUT_CLASS =
  "max-h-80 overflow-auto rounded-md bg-code px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre";

/**
 * Output streamed by the tool while it runs (its `pi.live` slot). The slot keeps the tail, so a
 * note says how many earlier lines it dropped.
 */
function LiveToolOutput({ callId }: { callId: string }) {
  const output = useToolSlotOutput(callId);
  const dropped = useToolSlotDroppedLines(callId);
  if (output === undefined || output === "") {
    return <p className="text-xs text-muted-foreground">No output yet.</p>;
  }
  return (
    <>
      {dropped === 0 ? null : (
        <p className="text-xs text-muted-foreground">
          Showing the latest output; {formatCount(dropped)} earlier{" "}
          {dropped === 1 ? "line was" : "lines were"} trimmed.
        </p>
      )}
      <pre className={OUTPUT_CLASS} aria-label="Output so far">
        {output}
      </pre>
    </>
  );
}

/** Copy the command a shell call ran, and its output once it has finished (W10 item 8). */
function ShellCopyBar({
  command,
  result,
}: {
  command: string;
  result: ToolResultMessage | undefined;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      <CopyButton label="Copy command" showLabel copy={() => copyText(command)} />
      {result === undefined ? null : (
        <CopyButton label="Copy output" showLabel copy={() => copyText(toolResultText(result))} />
      )}
    </div>
  );
}

/**
 * One tool call (FR-30): a collapsed line, `$ <command>` for a shell tool or the tool's name and
 * first argument otherwise, with its state (running, exit code, done, error). Expanded, the line
 * wraps to the full command (or the arguments show), then the output, or the output streamed so
 * far while the tool runs. Images the tool returned stay visible under the line.
 */
export function ToolBlock({
  call,
  result,
}: {
  call: ToolCallPart;
  result: ToolResultMessage | undefined;
}) {
  const slotStatus = useToolSlotStatus(call.id);
  const state = toolState(result, slotStatus);
  const command = shellCommand(call);
  const images = result === undefined ? [] : toolResultImages(result);
  const failed = isFailure(state);
  const viewer = useFileViewer();
  const fileRef = toolFileRef(call);

  return (
    <Collapsible
      // `isolate`: the path link's `z-10` lifts it over the toggle only, never over the sticky
      // chat header when the block scrolls under it.
      className="isolate rounded-lg border bg-background/40"
      data-tool-state={state.kind}
      data-exit-code={state.kind === "exited" ? state.exitCode : undefined}
    >
      {fileRef === undefined || viewer === null ? (
        <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-2 data-[state=open]:items-start rounded-lg px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:mt-0.5 group-data-[state=open]:rotate-90"
          />
          {command === undefined ? (
            <>
              <span className="shrink-0 font-mono text-[0.8125rem] font-medium">{call.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                {summarizeArguments(call.arguments)}
              </span>
            </>
          ) : (
            // Truncated while closed; open, the line wraps to show the whole command.
            <span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem] group-data-[state=open]:whitespace-pre-wrap group-data-[state=open]:[overflow-wrap:anywhere]">
              <span aria-hidden className="text-muted-foreground select-none">
                ${" "}
              </span>
              {command}
            </span>
          )}
          <span
            className={cn(
              "flex shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums group-data-[state=open]:mt-0.5",
              failed && "text-destructive",
            )}
          >
            <StateIcon state={state} />
            {stateLabel(state)}
          </span>
        </CollapsibleTrigger>
      ) : (
        // The path is a link beside the toggle, not inside it: the toggle's `after:` box covers
        // the row so a click anywhere else still opens the block.
        <div className="relative flex min-h-10 items-center gap-2 px-3 py-2">
          <CollapsibleTrigger className="group flex shrink-0 items-center gap-2 rounded-lg outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50">
            <ChevronRightIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
            />
            <span className="font-mono text-[0.8125rem] font-medium">{call.name}</span>
          </CollapsibleTrigger>
          <span className="flex min-w-0 flex-1">
            <FileLink
              fileRef={fileRef}
              className="z-10 inline-block max-w-full truncate bg-transparent px-0 py-0 text-xs [overflow-wrap:normal]"
              fallback={null}
            >
              {fileRef.path}
            </FileLink>
          </span>
          <span
            className={cn(
              "flex shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums",
              failed && "text-destructive",
            )}
          >
            <StateIcon state={state} />
            {stateLabel(state)}
          </span>
        </div>
      )}
      {images.length === 0 ? null : (
        <div className="px-3 pb-3">
          <InlineImages images={images} label={`from ${call.name}`} />
        </div>
      )}
      <CollapsibleContent className="flex flex-col gap-2 border-t px-3 py-3">
        {command === undefined ? null : <ShellCopyBar command={command} result={result} />}
        {command === undefined ? (
          <pre className={OUTPUT_CLASS} aria-label="Arguments">
            {JSON.stringify(call.arguments, null, 2)}
          </pre>
        ) : null}
        {result === undefined ? (
          <LiveToolOutput callId={call.id} />
        ) : (
          // A nonzero exit is ordinary output (the code is in the line above); a tool error is red.
          <pre
            className={cn(OUTPUT_CLASS, state.kind === "error" && "text-destructive")}
            aria-label="Result"
          >
            {toolResultText(result) || "(no text output)"}
          </pre>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
