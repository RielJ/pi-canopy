import { useParams } from "@tanstack/react-router";
import { createContext, use } from "react";

/**
 * The pane a chat is in, when Terminals shows several side by side (sessions spec §5.7). The URL
 * names the focused pane's thread, so only that pane may read what else the URL holds.
 */
export type Pane = {
  /** The session (tree) the pane's thread belongs to. */
  readonly rootId: string;
  /** PA-2: `Esc`, and whatever the URL opens over a chat, go to this pane only. */
  readonly focused: boolean;
};

/** `null` where a page shows one chat: it has the focus, and the URL names its session. */
export const PaneContext = createContext<Pane | null>(null);

export function usePaneFocused(): boolean {
  return use(PaneContext)?.focused ?? true;
}

/** The session of the chat around the caller; undefined on a page that is not in one. */
export function useSessionRootId(): string | undefined {
  const fromUrl = useParams({ strict: false }).rootId;
  return use(PaneContext)?.rootId ?? fromUrl;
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
