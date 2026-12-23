import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ChatDropzone } from "@/features/chat/composer/composer";
import { useChatSend } from "@/features/chat/composer/queries";
import { ScrollerContext } from "@/features/chat/transcript/scroll/scroller";
import { Transcript } from "@/features/chat/transcript/transcript";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import { ChevronUpIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useStore } from "zustand";
import { useSetupAgent, type SetupAgent } from "./setup-source";

const ABOUT = "Reads this repo and proposes changes on the steps. It closes when you finish.";
const STARTER = "Look through this repo and propose what each setup step should have.";

/** Beside the steps on a wide screen (PS-1a). */
export function SetupAgentColumn({ projectId, pending }: { projectId: string; pending: number }) {
  const agent = useSetupAgent(projectId);
  return (
    <aside aria-label="Setup agent" className="flex w-95 shrink-0 flex-col border-l bg-background">
      <div className="flex flex-col gap-1 border-b px-4 py-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm">
          <AgentStatus running={agent.running} pending={pending} />
        </h2>
        <p className="text-xs text-pretty text-muted-foreground">{ABOUT}</p>
      </div>
      <AgentChat agent={agent} />
    </aside>
  );
}

/** Below that width: one line above the footer that opens the agent in a sheet. */
export function SetupAgentPeek({ projectId, pending }: { projectId: string; pending: number }) {
  const agent = useSetupAgent(projectId);
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="-mx-4 -mt-3 flex min-h-11 items-center gap-2 border-b px-4 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:-mx-7 md:px-7"
      >
        <AgentStatus running={agent.running} pending={pending} />
        <ChevronUpIcon aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          ref={content}
          side="bottom"
          className="h-[85dvh] gap-0 overflow-hidden rounded-t-xl bg-background data-[side=bottom]:h-[85dvh]"
          // The composer would open the keyboard over the transcript.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content.current?.focus();
          }}
        >
          <SheetHeader className="border-b pr-14">
            <SheetTitle className="flex min-w-0 items-center gap-2 text-sm">
              <AgentStatus running={agent.running} pending={pending} />
            </SheetTitle>
            <SheetDescription className="text-xs text-pretty">{ABOUT}</SheetDescription>
          </SheetHeader>
          <AgentChat agent={agent} />
        </SheetContent>
      </Sheet>
    </>
  );
}

function AgentStatus({ running, pending }: { running: boolean; pending: number }) {
  return (
    <>
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", running ? "bg-primary" : "bg-border")}
      />
      <span className="font-medium">Setup agent</span>
      <span className="truncate font-normal text-muted-foreground">
        {running
          ? "Working"
          : pending === 0
            ? "Ready"
            : `${pending} ${pending === 1 ? "change" : "changes"} to review`}
      </span>
    </>
  );
}

function AgentChat({ agent: { source, sync } }: { agent: SetupAgent }) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const isEmpty = useStore(sync.store, (state) => state.loaded && state.rows.length === 0);
  return (
    <div
      ref={setScroller}
      className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain"
    >
      <ScrollerContext value={scroller ?? undefined}>
        <ChatDropzone
          source={source}
          store={sync.store}
          placeholder="Tell the agent what you’re building"
          // The setup agent has one mode, so there is no mode to show.
          slots={{ mode: <></> }}
        >
          <Transcript sync={sync} queued={isEmpty ? <Starter agent={{ source }} /> : undefined} />
        </ChatDropzone>
      </ScrollerContext>
    </div>
  );
}

/** In an empty chat: one press for the usual first message. */
function Starter({ agent: { source } }: { agent: Pick<SetupAgent, "source"> }) {
  const send = useChatSend(source);
  const requestId = useRequestId();
  return (
    <div className="flex flex-col items-start gap-3 py-3">
      <p className="text-sm text-pretty text-muted-foreground">
        Say what you’re building, or let it start from the repo.
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-11 md:h-9"
        disabled={send.isPending || send.isSuccess}
        onClick={() =>
          send.mutate({ text: STARTER, images: [], requestId: requestId({ text: STARTER }) })
        }
      >
        Propose a setup
      </Button>
      {send.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Not sent: {errorMessage(send.error)}
        </p>
      ) : null}
    </div>
  );
}
