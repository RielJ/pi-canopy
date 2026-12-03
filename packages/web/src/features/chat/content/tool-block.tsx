import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { FileLink } from "@/features/files/file-link";
import { useFileViewer } from "@/features/files/file-viewer-context";
import type { FileRef } from "@/features/files/parse-file-ref";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { InlineImages } from "./inline-images";
import {
  patchHunks,
  patchPreview,
  type Hunk,
  type PatchPreview,
  type PreviewLine,
} from "./patch-preview";
import { commandLabel } from "./shell-read";
import { STEP_GRID, StepIcon } from "../transcript/step";
import { diffStat, editPatch, isKnownTool, toolVerb, type DiffStat } from "./tool-summary";
import { useToolSlotDroppedLines, useToolSlotOutput, useToolSlotStatus } from "../thread-context";
import {
  formatCount,
  toolResultImages,
  toolResultText,
  type ToolCallPart,
  type ToolResultMessage,
} from "../transcript/transcript-model";

/**
 * Where a call stands. `writing`: the model is still streaming its arguments. `waiting`: its
 * arguments are written, and it runs once the reply ends. `exited` is a shell command that
 * finished with an exit code (the `run` tool's `details.exitCode`); `done` and `error` are every
 * other finished call.
 */
export type ToolState =
  | { readonly kind: "writing" }
  | { readonly kind: "waiting" }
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

/** A call in a reply still streaming: the last part is being written, the rest wait to run. */
export type StreamedCall = "writing" | "waiting";

export function toolState(
  result: ToolResultMessage | undefined,
  slotStatus: string | undefined,
  streamed?: StreamedCall,
): ToolState {
  if (result === undefined) {
    if (slotStatus !== undefined && slotStatus !== "done") return { kind: "running" };
    return streamed === undefined ? { kind: "unanswered" } : { kind: streamed };
  }
  const exitCode = exitCodeOf(result);
  if (exitCode !== undefined) return { kind: "exited", exitCode };
  return { kind: result.isError ? "error" : "done" };
}

function isFailure(state: ToolState): boolean {
  return state.kind === "error" || (state.kind === "exited" && state.exitCode !== 0);
}

/**
 * The line's right end: a spinner while running, the exit code of a shell command, `+N −M` for a
 * file change, or the failure. A plain success says nothing: the line itself is the record.
 */
function StateMeta({ state, stat }: { state: ToolState; stat: DiffStat | undefined }) {
  switch (state.kind) {
    case "writing":
      return <>Writing…</>;
    case "waiting":
      return <>Waiting</>;
    case "running":
      return <>Running</>;
    case "exited":
      return (
        <span className={cn(state.exitCode === 0 && "opacity-70")}>exit {state.exitCode}</span>
      );
    case "error":
      return <>Error</>;
    case "unanswered":
      return (
        <>
          <CircleDashedIcon aria-hidden className="size-3.5" />
          No result
        </>
      );
    case "done":
      return stat === undefined ? (
        <span className="sr-only">Done</span>
      ) : (
        <DiffStatLabel stat={stat} />
      );
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function DiffStatLabel({ stat }: { stat: DiffStat }) {
  return (
    <span>
      <span className="text-status-done">+{stat.added}</span>{" "}
      <span className="text-destructive">−{stat.removed}</span>
    </span>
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

/** A failed call's output: the destructive tint, so the failure reads without opening anything. */
const FAILED_OUTPUT_CLASS = "bg-destructive/10 text-destructive";

/** A corner copy button: shown on hover or focus with a mouse, always on touch. */
const CORNER_COPY_CLASS =
  "bg-background/85 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/copy:opacity-100 pointer-coarse:opacity-100 pointer-fine:group-hover/copy:opacity-100 data-[copied=true]:opacity-100";

/**
 * An output block with copy buttons in its top-right corner: the output itself, and the command
 * when the call ran one, with a terminal icon so the pair doesn't read as one button twice. With a mouse the buttons show while the block is hovered or has focus; on
 * touch, where there is no hover, they always show. They sit outside the scrolling `<pre>`, so they
 * stay in the corner while the text scrolls. No output button when `text` is empty.
 */
function CopyablePre({
  label,
  copyLabel,
  text,
  command,
  className,
  children,
}: {
  label: string;
  copyLabel: string;
  text: string;
  command?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="group/copy relative">
      <pre className={cn(OUTPUT_CLASS, className)} aria-label={label}>
        {children}
      </pre>
      <div className="absolute top-1 right-1 flex gap-1">
        {command === undefined ? null : (
          <CopyButton
            label="Copy command"
            icon={SquareTerminalIcon}
            copy={() => copyText(command)}
            className={CORNER_COPY_CLASS}
          />
        )}
        {text === "" ? null : (
          <CopyButton label={copyLabel} copy={() => copyText(text)} className={CORNER_COPY_CLASS} />
        )}
      </div>
    </div>
  );
}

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

/** Copy the command a running shell call runs (W10 item 8); once done, the output's corner has it. */
function ShellCopyBar({ command }: { command: string }) {
  return (
    <div className="flex flex-wrap gap-1">
      <CopyButton label="Copy command" showLabel copy={() => copyText(command)} />
    </div>
  );
}

/** The line's state column, right-aligned; red when the call failed. */
function StateColumn({
  state,
  stat,
  className,
}: {
  state: ToolState;
  stat: DiffStat | undefined;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums",
        isFailure(state) && "text-destructive",
        className,
      )}
    >
      <StateMeta state={state} stat={stat} />
    </span>
  );
}

/**
 * What the call did, opened: an edit's whole diff, or the arguments of an unknown tool and the
 * output. A running shell call has its copy bar above the output so far.
 */
function ToolDetails({
  call,
  result,
  state,
  command,
  path,
  onCollapse,
}: {
  call: ToolCallPart;
  result: ToolResultMessage | undefined;
  state: ToolState;
  command: string | undefined;
  path: string;
  onCollapse: () => void;
}) {
  const patch = state.kind === "done" ? editPatch(result) : undefined;
  if (patch !== undefined) {
    return (
      <DiffBox
        label={`All changes in ${path}`}
        hunks={patchHunks(patch)}
        full
        footer={<DiffFooter icon={ChevronUpIcon} label="Show less" onClick={onCollapse} />}
      />
    );
  }
  const failed = isFailure(state);
  const args = JSON.stringify(call.arguments, null, 2);
  const output = result === undefined ? "" : toolResultText(result);
  return (
    <>
      {command === undefined || result !== undefined ? null : <ShellCopyBar command={command} />}
      {command === undefined && !isKnownTool(call.name) ? (
        <CopyablePre label="Arguments" copyLabel="Copy arguments" text={args}>
          {args}
        </CopyablePre>
      ) : null}
      {result === undefined ? (
        <LiveToolOutput callId={call.id} />
      ) : (
        <CopyablePre
          label="Result"
          copyLabel={failed ? "Copy error" : "Copy output"}
          text={output}
          command={command}
          className={cn(failed && FAILED_OUTPUT_CLASS)}
        >
          {output || "(no text output)"}
        </CopyablePre>
      )}
    </>
  );
}

const PREVIEW_LINE_CLASS = {
  add: "bg-status-done/15 text-foreground",
  remove: "bg-destructive/10 text-destructive",
  context: "text-muted-foreground",
} as const satisfies Record<PreviewLine["kind"], string>;

const PREVIEW_SIGN = { add: "+", remove: "−", context: " " } as const satisfies Record<
  PreviewLine["kind"],
  string
>;

/** The start of an edit's change under its closed row; Show N more lines opens the full diff. */
function EditPreview({
  preview,
  path,
  onShowMore,
}: {
  preview: PatchPreview;
  path: string;
  onShowMore: () => void;
}) {
  const { lines, hidden } = preview;
  return (
    <DiffBox
      label={`Changes in ${path}`}
      hunks={[lines]}
      fade={hidden > 0}
      footer={
        hidden === 0 ? undefined : (
          <DiffFooter
            icon={ChevronDownIcon}
            label={`Show ${formatCount(hidden)} more ${hidden === 1 ? "line" : "lines"}`}
            onClick={onShowMore}
          />
        )
      }
    />
  );
}

/** The footer under an edit's lines: Show N more lines on the preview, Show less on the full diff. */
function DiffFooter({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof ChevronDownIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-1.5 border-t px-2 py-1 font-sans text-xs text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </button>
  );
}

/**
 * An edit's lines, numbered: the preview under its closed row (`fade` when more follow) or, `full`,
 * every hunk with a gap between them, wrapping and scrolling inside a fixed height.
 */
function DiffBox({
  label,
  hunks,
  fade = false,
  full = false,
  footer,
}: {
  label: string;
  hunks: readonly Hunk[];
  fade?: boolean;
  full?: boolean;
  footer?: ReactNode;
}) {
  return (
    <figure
      aria-label={label}
      className="mt-0.5 mb-2 overflow-hidden rounded-md border bg-muted/30 font-mono text-xs leading-5"
    >
      <div
        className={cn(
          "py-1",
          full && "max-h-[50dvh] overflow-auto",
          fade && "[mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]",
        )}
      >
        {hunks.map((hunk, hunkIndex) => (
          // Hunks never reorder; their position is their identity.
          // oxlint-disable-next-line react/no-array-index-key
          <div key={hunkIndex}>
            {hunkIndex === 0 ? null : (
              <div aria-hidden className="px-2 text-muted-foreground/60 select-none">
                ⋯
              </div>
            )}
            {hunk.map((line, index) => (
              <div
                data-change={line.kind}
                // A diff can repeat a line verbatim; its position is its identity.
                // oxlint-disable-next-line react/no-array-index-key
                key={index}
                className={cn("flex gap-3 px-2", PREVIEW_LINE_CLASS[line.kind])}
              >
                <span className="w-8 shrink-0 text-right text-muted-foreground/70 tabular-nums select-none">
                  {line.number}
                </span>
                <span aria-hidden className="shrink-0 select-none">
                  {PREVIEW_SIGN[line.kind]}
                </span>
                <span
                  className={cn(
                    "min-w-0",
                    full ? "whitespace-pre-wrap wrap-anywhere" : "truncate whitespace-pre",
                  )}
                >
                  {line.text || " "}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
      {footer}
    </figure>
  );
}

/** The line's hover and focus box; `-mx-1.5` keeps the text on the step column's left edge. */
const LINE_CLASS =
  "-mx-1.5 flex min-h-7 items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-sm hover:bg-muted/60";

/**
 * The step's gutter icon: a spinner while the call is written or runs; for a shell command a check on exit 0
 * and a cross otherwise; an alert on a tool error; else the tool's icon.
 */
function GutterIcon({ state, name }: { state: ToolState; name: string }) {
  if (state.kind === "running" || state.kind === "writing") return <Spinner />;
  if (state.kind === "exited") {
    return state.exitCode === 0 ? (
      <CheckIcon className="text-status-done" />
    ) : (
      <XIcon className="text-destructive" />
    );
  }
  if (state.kind === "error") return <CircleAlertIcon className="text-destructive" />;
  const { icon: Icon } = toolVerb(name);
  return <Icon />;
}

/**
 * One tool call (FR-30) as a step: its icon in the gutter, then a verb ("Read", "Edited", "Ran"),
 * the target, and the state at the right end (running, exit code, `+N −M`, error). A shell line
 * shows the command without its leading `cd`, and the whole command once opened. Clicking the line
 * opens what the call did: the diff of an edit, the output of the rest, or the output streamed so
 * far while it runs. A failed call starts open, its output on a red tint. Images the tool returned
 * stay visible under the line.
 */
export function ToolBlock({
  call,
  result,
  streamed,
}: {
  call: ToolCallPart;
  result: ToolResultMessage | undefined;
  /** Set while the reply holding the call still streams. */
  streamed?: StreamedCall;
}) {
  const slotStatus = useToolSlotStatus(call.id);
  const state = toolState(result, slotStatus, streamed);
  const command = shellCommand(call);
  const images = result === undefined ? [] : toolResultImages(result);
  const failed = isFailure(state);
  // A failure opens itself, including one that fails after the line mounted, until the user
  // toggles it.
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? failed;
  const viewer = useFileViewer();
  const fileRef = toolFileRef(call);
  const stat = diffStat(call, result);
  const { verb } = toolVerb(call.name);
  // A closed, finished edit previews its first change; opened, the full diff replaces it.
  const patch = state.kind === "done" ? editPatch(result) : undefined;
  const preview = open || patch === undefined ? undefined : patchPreview(patch);
  const path = fileRef?.path ?? summarizeArguments(call.arguments);

  return (
    <Collapsible
      open={open}
      onOpenChange={setChosen}
      // `isolate`: the path link's `z-10` lifts it over the toggle only, never over the sticky
      // chat header when the line scrolls under it.
      className={cn("isolate", STEP_GRID)}
      data-tool-state={state.kind}
      data-exit-code={state.kind === "exited" ? state.exitCode : undefined}
    >
      <StepIcon>
        <GutterIcon state={state} name={call.name} />
      </StepIcon>
      <div className="min-w-0">
        {fileRef === undefined || viewer === null ? (
          <CollapsibleTrigger
            className={cn(
              LINE_CLASS,
              "group w-[calc(100%+0.75rem)] data-[state=open]:items-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
          >
            <span className="shrink-0 text-muted-foreground">{verb}</span>{" "}
            {command === undefined ? (
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {summarizeArguments(call.arguments)}
              </span>
            ) : open ? (
              // Open, the line wraps to show the whole command, `cd` and all.
              <span className="min-w-0 flex-1 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {command}
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {commandLabel(command)}
              </span>
            )}
            <StateColumn state={state} stat={stat} className="h-5" />
          </CollapsibleTrigger>
        ) : (
          // The path is a link beside the toggle, not inside it: the toggle's `after:` box covers
          // the line so a click anywhere else still opens it.
          <div className={cn(LINE_CLASS, "relative w-[calc(100%+0.75rem)]")}>
            <CollapsibleTrigger className="flex shrink-0 items-center gap-2 rounded-md outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50">
              <span className="text-muted-foreground">{verb}</span>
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
            <StateColumn state={state} stat={stat} />
          </div>
        )}
        {images.length === 0 ? null : (
          <div className="pt-1 pb-2">
            <InlineImages images={images} label={`from ${call.name}`} />
          </div>
        )}
        {preview === undefined ? null : (
          <EditPreview preview={preview} path={path} onShowMore={() => setChosen(true)} />
        )}
        <CollapsibleContent className="flex flex-col gap-2 pt-1 pb-2">
          <ToolDetails
            call={call}
            result={result}
            state={state}
            command={command}
            path={path}
            onCollapse={() => setChosen(false)}
          />
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
