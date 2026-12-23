import { useParams } from "@tanstack/react-router";
import type { ShellId } from "@pi-canopy/shared/shells/shell";
import { createContext, use } from "react";

/**
 * The pane a chat is in, when Terminals shows several side by side (sessions spec §5.7). The URL
 * names the focused pane's thread, so only that pane may read what else the URL holds.
 */
export type Pane = {
  /** The session (tree) the pane's thread belongs to; undefined in a new session. */
  readonly rootId: string | undefined;
  /** PA-2: `Esc`, and whatever the URL opens over a chat, go to this pane only. */
  readonly focused: boolean;
  /** Other panes are on screen beside it: no side column, and a file covers the chat. */
  readonly isCompact: boolean;
  readonly isZoomed: boolean;
  /** Undefined where the pane can't: four are open, or it is the only one. */
  readonly split: (() => void) | undefined;
  readonly toggleZoom: (() => void) | undefined;
  readonly close: (() => void) | undefined;
  /** Opens a shell in a pane beside this one; undefined where one pane shows at a time. */
  readonly showShell: ((shellId: ShellId) => void) | undefined;
};

/** `null` where a page shows one chat: it has the focus, and the URL names its session. */
export const PaneContext = createContext<Pane | null>(null);

export function usePaneFocused(): boolean {
  return use(PaneContext)?.focused ?? true;
}

export function useIsPaneCompact(): boolean {
  return use(PaneContext)?.isCompact ?? false;
}

/** The session of the chat around the caller; undefined on a page that is not in one. */
export function useSessionRootId(): string | undefined {
  const fromUrl = useParams({ strict: false }).rootId;
  const pane = use(PaneContext);
  return pane === null ? fromUrl : pane.rootId;
}

/** Marks a chat's outermost element, so a lookup can tell one chat's parts from another's. */
export const CHAT_PANE_ATTRIBUTE = "data-chat-pane";

/** The chat `element` is in, or null outside every chat (a dialog, the app header). */
export function chatPaneOf(element: Element | null): Element | null {
  return element?.closest(`[${CHAT_PANE_ATTRIBUTE}]`) ?? null;
}

/** Whether an event on `target` belongs to a chat other than the one `element` is in. */
export function isInOtherPane(target: EventTarget | null, element: Element | null): boolean {
  const owner = target instanceof Element ? chatPaneOf(target) : null;
  return owner !== null && owner !== chatPaneOf(element);
}
