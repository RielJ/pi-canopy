import { ChatPage } from "@/features/chat/chat-page";
import { useThreadFacts } from "@/features/chat/header/thread-facts";
import { FRAME_HEIGHT, LEFT_COLUMN_QUERY } from "@/features/chat/page-frame";
import { NewSession } from "@/features/sessions/new-session";
import { ShellPage } from "@/features/shells/shell-page";
import { Hideable } from "@/lib/hideable";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  Activity,
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Group, Panel, Separator, type GroupProps } from "react-resizable-panels";
import { AheadContext } from "./ahead-threads";
import {
  closePane,
  focusPane,
  MAX_PANES,
  panesOf,
  resize,
  showBeside,
  sizesOf,
  splitPane,
  toggleZoom,
  type PaneItem,
  type PaneLayout,
  type ThreadContent,
} from "./layout";
import { PaneContext, type Pane } from "./pane";
import type { Panes } from "./use-panes";

/**
 * Below lg the window scrolls, so the one pane is as tall as its chat. The library sets its styles
 * on the element; these undo them there, which keeps the chat mounted when a tablet is turned.
 * Its 0px basis would leave the page one screen tall, and the app header would scroll away with it.
 */
const GROUP =
  "max-lg:h-auto! max-lg:flex-1 max-lg:overflow-visible! max-lg:touch-auto! max-lg:*:data-panel:basis-auto! lg:min-h-0 lg:flex-1";
const PANEL =
  "flex min-w-0 flex-col max-lg:max-h-none! max-lg:overflow-visible! max-lg:touch-auto! lg:overflow-hidden!";
const SEPARATOR =
  "bg-border outline-none transition-colors data-[separator=active]:bg-primary data-[separator=focus]:bg-ring data-[separator=hover]:bg-foreground/30";

/** Terminals' panes (sessions spec §5.7). Below lg only the focused one shows (PA-7). */
export function PanesView({
  layout,
  panes,
  kept,
  isShown: isPageShown,
}: {
  layout: PaneLayout;
  panes: Panes;
  /** Below lg: the chats that stay mounted, the one on screen included. */
  kept: readonly ThreadContent[];
  /** False while another page covers the panes and only keeps them mounted. */
  isShown: boolean;
}) {
  const isWide = useMediaQuery(LEFT_COLUMN_QUERY);
  const isShown = (pane: PaneItem) => isWide || pane.id === layout.focusedId;
  const rows = layout.rows
    .map((row) => ({ ...row, panes: row.panes.filter(isShown) }))
    .filter((row) => row.panes.length > 0);
  const onResized: GroupProps["onLayoutChanged"] = (sizes, { isUserInteraction }) => {
    if (isUserInteraction) panes.update((current) => resize(current, sizes));
  };
  return (
    <div className={cn("relative flex min-w-0 flex-1 flex-col", FRAME_HEIGHT)}>
      <Group
        id="pane-rows"
        orientation="vertical"
        className={GROUP}
        defaultLayout={sizesOf(layout, rows)}
        onLayoutChanged={onResized}
      >
        {rows.map((row, rowIndex) => (
          <Fragment key={row.id}>
            {rowIndex === 0 ? null : (
              <Separator className={cn(SEPARATOR, "h-px")} aria-label="Resize the rows" />
            )}
            <Panel id={row.id} minSize={220} className={PANEL}>
              <Group
                id={`${row.id}-panes`}
                orientation="horizontal"
                className={GROUP}
                defaultLayout={sizesOf(layout, row.panes)}
                onLayoutChanged={onResized}
              >
                {row.panes.map((pane, index) => (
                  <Fragment key={pane.id}>
                    {index === 0 ? null : (
                      <Separator className={cn(SEPARATOR, "w-px")} aria-label="Resize the panes" />
                    )}
                    <Panel id={pane.id} minSize={320} className={PANEL}>
                      <PaneFrame
                        pane={pane}
                        layout={layout}
                        panes={panes}
                        isWide={isWide}
                        kept={kept}
                        isPageShown={isPageShown}
                      />
                    </Panel>
                  </Fragment>
                ))}
              </Group>
            </Panel>
          </Fragment>
        ))}
      </Group>
    </div>
  );
}

function PaneFrame({
  pane,
  layout,
  panes,
  isWide,
  kept,
  isPageShown,
}: {
  pane: PaneItem;
  layout: PaneLayout;
  panes: Panes;
  isWide: boolean;
  kept: readonly ThreadContent[];
  isPageShown: boolean;
}) {
  const { id, content } = pane;
  const count = panesOf(layout).length;
  const focused = id === layout.focusedId;
  const isZoomed = isWide && layout.isZoomed;
  const isCompact = isWide && count > 1 && !isZoomed;
  const byButton = { takesKeyboard: true };
  const navigate = useNavigate();
  const { projectId = "" } = useParams({ strict: false });
  /** Its shell is closed. The last pane has nothing left to show, so it goes to the list. */
  const onShellGone = () => {
    if (count > 1) panes.update((current) => closePane(current, id));
    else void navigate({ to: "/p/$projectId/terminal", params: { projectId }, replace: true });
  };
  const focus = () => {
    if (!focused) panes.update((current) => focusPane(current, id));
  };
  const context: Pane = {
    rootId: content.kind === "thread" ? content.rootId : undefined,
    focused,
    isCompact,
    isZoomed,
    split:
      count >= MAX_PANES
        ? undefined
        : () => panes.update((current) => splitPane(focusPane(current, id)), byButton),
    toggleZoom:
      count === 1
        ? undefined
        : () => panes.update((current) => toggleZoom(focusPane(current, id)), byButton),
    close:
      count === 1 ? undefined : () => panes.update((current) => closePane(current, id), byButton),
    showShell: !isWide
      ? undefined
      : (shellId) =>
          panes.update(
            (current) => showBeside(focusPane(current, id), { kind: "shell", shellId }),
            byButton,
          ),
  };
  const own = content.kind === "thread" ? [content] : [];
  return (
    // PA-4: hidden, it keeps its draft and place but lets go of its live updates.
    <Activity mode={isZoomed && !focused ? "hidden" : "visible"}>
      <PaneContext value={context}>
        <PaneBox
          focused={focused}
          keyboardMoves={panes.keyboardMoves}
          onEnter={focus}
          className={cn(isZoomed && focused && "lg:absolute lg:inset-0 lg:z-10 lg:bg-background")}
        >
          {isCompact && focused ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-primary"
            />
          ) : null}
          {content.kind === "new" ? (
            <NewSession />
          ) : content.kind === "shell" ? (
            <ShellPage key={content.shellId} shellId={content.shellId} onGone={onShellGone} />
          ) : null}
          {/* The one on screen comes first, so a lookup in the document finds its parts. */}
          {(isWide ? own : kept).map((thread) => (
            <KeptThread
              key={thread.threadId}
              content={thread}
              pane={context}
              isShown={
                isPageShown && content.kind === "thread" && content.threadId === thread.threadId
              }
              onMoved={(moved) => panes.moveToSession(id, moved)}
              onArchived={() => panes.update((current) => closePane(current, id))}
            />
          ))}
        </PaneBox>
      </PaneContext>
    </Activity>
  );
}

/** A press or a key inside gives the pane the focus; a pane button or key gives it the keyboard. */
function PaneBox({
  focused,
  keyboardMoves,
  onEnter,
  className,
  children,
}: {
  focused: boolean;
  keyboardMoves: number;
  onEnter: () => void;
  className: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const seenMoves = useRef(keyboardMoves);
  useEffect(() => {
    if (seenMoves.current === keyboardMoves) return;
    seenMoves.current = keyboardMoves;
    if (!focused) return;
    const target = box.current?.querySelector("textarea") ?? box.current;
    target?.focus({ preventScroll: true });
  }, [focused, keyboardMoves]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      data-pane={focused ? "focused" : ""}
      onPointerDownCapture={onEnter}
      // Tab's keyup lands in the pane it moved into.
      onKeyUpCapture={onEnter}
      className={cn("relative flex min-w-0 flex-1 flex-col outline-none lg:min-h-0", className)}
    >
      {children}
    </div>
  );
}

type KeptThreadProps = {
  readonly content: ThreadContent;
  readonly pane: Pane;
  readonly isShown: boolean;
  readonly onMoved: (content: ThreadContent) => void;
  readonly onArchived: () => void;
};

/**
 * A chat that stays mounted while another page shows. Hidden, its effects are off: no
 * subscription, no key handler, no scrolling, and its open menus and sheets close. It is not the
 * focused pane either, so nothing in the URL is for it. It then renders once more, and not again
 * until it shows.
 */
const KeptThread = memo(
  function KeptThread({ content, pane, isShown, onMoved, onArchived }: KeptThreadProps) {
    const [wasShown, setWasShown] = useState(isShown);
    if (isShown && !wasShown) setWasShown(true);
    const hidden = useMemo<Pane>(
      () => ({
        rootId: content.rootId,
        focused: false,
        isCompact: false,
        isZoomed: false,
        split: undefined,
        toggleZoom: undefined,
        close: undefined,
        showShell: undefined,
      }),
      [content.rootId],
    );
    return (
      <Hideable isShown={isShown}>
        <AheadContext value={!isShown && !wasShown}>
          <PaneContext value={isShown ? pane : hidden}>
            <ThreadPane
              content={content}
              focused={isShown && pane.focused}
              onMoved={onMoved}
              onArchived={onArchived}
            />
          </PaneContext>
        </AheadContext>
      </Hideable>
    );
  },
  (before, after) => !before.isShown && !after.isShown,
);

/**
 * One thread's chat. A link can name a session the thread is no longer in (a Grow chat became its
 * own session), so a thread whose header names another one goes there. PA-5: it closes when the
 * session is archived; one opened from the archive on purpose stays.
 */
function ThreadPane({
  content,
  focused,
  onMoved,
  onArchived,
}: {
  content: ThreadContent;
  focused: boolean;
  onMoved: (content: ThreadContent) => void;
  onArchived: () => void;
}) {
  const facts = useThreadFacts(content.threadId);
  const actualRootId = facts?.rootId;
  const isMoved = actualRootId !== undefined && actualRootId !== content.rootId;
  useEffect(() => {
    if (isMoved) onMoved({ ...content, rootId: actualRootId });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per wrong session, not per render
  }, [isMoved, actualRootId]);

  const isArchived = facts === undefined ? undefined : facts.archivedAncestor !== undefined;
  const wasArchived = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const before = wasArchived.current;
    wasArchived.current = isArchived;
    if (isArchived !== true || before === true) return;
    if (before === false || !focused) onArchived();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only when the archive state changes
  }, [isArchived]);

  return isMoved ? null : <ChatPage threadId={content.threadId} besideSessions />;
}
