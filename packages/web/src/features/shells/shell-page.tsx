import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useChatRows } from "@/features/chat-list/queries";
import { PaneControls } from "@/features/panes/pane-controls";
import { useActiveProject } from "@/features/projects/active-project";
import { useThisDevice } from "@/features/settings/sessions/queries";
import { StatusGlyph } from "@/features/threads/status-chip";
import { copyText } from "@/lib/copy-link";
import type { Shell } from "@pi-canopy/shared/shells/shell";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, CopyIcon, PencilIcon, SquareTerminalIcon, XIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { loadedShellTerminal, loadShellTerminal } from "./load-shell-terminal";
import { useCloseShell, useForgetShell, useProjectShells, useRenameShell } from "./queries";
import { shellName } from "./shell-name";
import type { ShellStatus } from "./shell-status";

const LazyShellTerminal = lazy(() =>
  loadShellTerminal().then((module) => ({ default: module.ShellTerminal })),
);

const INSTALL_TMUX = "brew install tmux";

/** One shell in a pane (sessions spec §5.8). `onGone`: it was closed, here or elsewhere. */
export function ShellPage({ shellId, onGone }: { shellId: string; onGone: () => void }) {
  const { projectId } = useActiveProject();
  const shells = useProjectShells(projectId);
  const shell = shells.data?.find(({ id }) => id === shellId);
  const isGone = shells.data !== undefined && shell === undefined;
  useEffect(() => {
    if (isGone) onGone();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when the shell goes
  }, [isGone]);

  if (shell !== undefined) return <OpenShell key={shell.id} shell={shell} />;
  if (!shells.isError) return null;
  return (
    <Notice title="Couldn't load the shell" text={shells.error.message}>
      <Button size="sm" variant="outline" onClick={() => void shells.refetch()}>
        Try again
      </Button>
    </Notice>
  );
}

function OpenShell({ shell }: { shell: Shell }) {
  const { projectId } = shell;
  const device = useThisDevice();
  const forget = useForgetShell(projectId);
  const [status, setStatus] = useState<ShellStatus>({ kind: "connecting" });
  // Chosen once: another component here would start the terminal again.
  const [ShellTerminal] = useState(() => loadedShellTerminal()?.ShellTerminal ?? LazyShellTerminal);
  const isOff = device.data?.shells === false || status.kind === "off";
  const onStatus = (next: ShellStatus) => {
    setStatus(next);
    if (next.kind === "ended") void forget(shell.id);
  };
  return (
    <section
      aria-label={`Shell ${shellName(shell)}`}
      className="flex min-h-0 flex-1 flex-col max-lg:h-[calc(100dvh-var(--app-header-h)-1px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-lg:flex-none"
    >
      <ShellHeader shell={shell} />
      <div className="relative min-h-0 flex-1">
        {isOff || device.data === undefined ? null : (
          <Suspense>
            <ShellTerminal
              shellId={shell.id}
              status={status}
              label={`${shellName(shell)} terminal`}
              onStatus={onStatus}
            />
          </Suspense>
        )}
        {isOff ? <ShellsOff /> : <StatusNotice shell={shell} status={status} />}
      </div>
    </section>
  );
}

function ShellsOff() {
  return (
    <Notice
      title="Shells are off on this device"
      text="A shell gives full control of the Mac canopy runs on. Allow this device there, in Settings, Devices."
    />
  );
}

/** What the empty screen means. It lets clicks through: a key has to reach the terminal below. */
function StatusNotice({ shell, status }: { shell: Shell; status: ShellStatus }) {
  if (status.kind === "not_started") {
    return (
      <Notice
        title={`Press any key to start ${shell.program}`}
        text={`It opens in ${shell.folder}. Nothing runs until then.`}
      />
    );
  }
  if (status.kind === "no_tmux") {
    return (
      <Notice
        title="Shells need tmux"
        text="Install it on the Mac canopy runs on, then press any key here. Sessions work without it."
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => copyText(INSTALL_TMUX, "Command copied")}
        >
          Copy “{INSTALL_TMUX}”
        </Button>
      </Notice>
    );
  }
  if (status.kind === "failed") {
    return (
      <Notice
        title="The shell didn't start"
        text={`${status.message} Press any key to try again.`}
      />
    );
  }
  return null;
}

function Notice({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center"
    >
      <SquareTerminalIcon aria-hidden className="mb-1 size-5 text-muted-foreground" />
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-84 text-small text-pretty wrap-anywhere text-muted-foreground">{text}</p>
      {children === undefined ? null : <div className="pointer-events-auto mt-1">{children}</div>}
    </div>
  );
}

/** `Shell in the Cookie sessions worktree`. */
function usePlace(shell: Shell): string {
  const { project } = useActiveProject();
  const chats = useChatRows({ archived: false });
  if (shell.threadId === null || shell.folder === project?.path)
    return "Shell in the project folder";
  const title = chats.data?.find(({ id }) => id === shell.threadId)?.title;
  return title === undefined ? `Shell in ${shell.folder}` : `Shell in the ${title} worktree`;
}

function ShellHeader({ shell }: { shell: Shell }) {
  const { projectId, state } = shell;
  const place = usePlace(shell);
  const name = shellName(shell);
  const rename = useRenameShell(projectId);
  const close = useCloseShell(projectId);
  const [isRenaming, setIsRenaming] = useState(false);
  const [asksToClose, setAsksToClose] = useState(false);
  const isRunning = state.kind === "running";
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b pr-3 pl-4">
      <Button
        asChild
        variant="ghost"
        size="icon"
        className="-ml-2 shrink-0 text-muted-foreground lg:hidden pointer-coarse:size-11"
      >
        <Link to="/p/$projectId/terminal" params={{ projectId }} aria-label="Sessions">
          <ChevronLeftIcon className="size-5" />
        </Link>
      </Button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs leading-5 text-muted-foreground" title={shell.folder}>
          {place}
        </p>
        <h1 className="flex min-w-0 items-center gap-1.5 font-mono text-[13px] leading-5">
          <SquareTerminalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          {isRenaming ? (
            <NameField
              name={name}
              onDone={(title) => {
                setIsRenaming(false);
                if (title !== undefined) rename.mutate({ id: shell.id, title });
              }}
            />
          ) : (
            <span className="truncate" title={name}>
              {name}
            </span>
          )}
        </h1>
      </div>
      {isRunning ? (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-status-running/15 px-2 py-0.5 text-xs text-status-running">
          <StatusGlyph tone="running" />
          Running
        </span>
      ) : null}
      <PaneControls
        menuLabel="Shell actions"
        onMenuCloseFocus={(event) => {
          // The name field has the focus; the menu would take it back to its button.
          if (isRenaming) event.preventDefault();
        }}
        menuItems={
          <>
            <DropdownMenuItem onSelect={() => copyText(shell.attachCommand, "Command copied")}>
              <CopyIcon />
              Copy attach command
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setIsRenaming(true)}>
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => (isRunning ? setAsksToClose(true) : close.mutate(shell.id))}
            >
              <XIcon />
              Close shell
            </DropdownMenuItem>
          </>
        }
      />
      <AlertDialog open={asksToClose} onOpenChange={setAsksToClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this shell?</AlertDialogTitle>
            <AlertDialogDescription>
              {isRunning ? `This stops ${state.command}.` : "Nothing is running in it."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => close.mutate(shell.id)}>
              Close shell
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </header>
  );
}

/** `onDone` gets the new name, null for an emptied field (back to its own name), or undefined. */
function NameField({
  name,
  onDone,
}: {
  name: string;
  onDone: (title: string | null | undefined) => void;
}) {
  const isDone = useRef(false);
  const finish = (value: string | undefined) => {
    if (isDone.current) return;
    isDone.current = true;
    const title = value?.trim();
    onDone(title === undefined || title === name ? undefined : title === "" ? null : title);
  };
  return (
    <input
      aria-label="Shell name"
      defaultValue={name}
      maxLength={80}
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the user asked to rename; the field is the target
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        else if (event.key === "Escape") finish(undefined);
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
      className="w-full min-w-0 rounded-md bg-muted px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
}
