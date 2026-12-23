import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  focusedPane,
  isSameContent,
  setContent,
  showContent,
  type PaneContent,
  type PaneLayout,
} from "./layout";
import { loadLayout, saveLayout } from "./panes-storage";

export type Panes = {
  /** Undefined until this device first opens something in the project. */
  readonly layout: PaneLayout | undefined;
  /**
   * Counts the changes made with a key or a pane's own buttons: each puts the keyboard in the
   * focused pane.
   */
  readonly keyboardMoves: number;
  readonly update: (
    change: (layout: PaneLayout) => PaneLayout,
    options?: { readonly takesKeyboard?: boolean },
  ) => void;
  /** The pane's thread turned out to be in another session. */
  readonly moveToSession: (paneId: string, content: PaneContent) => void;
};

function keyOf(content: PaneContent | undefined): string | undefined {
  if (content?.kind === "thread") return `${content.rootId}/${content.threadId}`;
  return content?.kind === "shell" ? `shell/${content.shellId}` : content?.kind;
}

/**
 * The project's panes. The URL names the focused pane's content, so a link, the session list and
 * the browser's Back all work on that pane; a change of focus here goes to the URL. Keyed by project
 * by its caller.
 */
export function usePanes({
  projectId,
  content,
}: {
  projectId: string;
  /** What the URL names; undefined on a page without panes (the list, All sessions). */
  content: PaneContent | undefined;
}): Panes {
  const navigate = useNavigate();
  const urlKey = keyOf(content);
  const [state, setState] = useState(() => {
    const saved = loadLayout(projectId);
    return {
      urlKey,
      layout: content === undefined ? saved : showContent(saved, content),
      keyboardMoves: 0,
    };
  });
  if (state.urlKey !== urlKey) {
    setState({
      ...state,
      urlKey,
      layout: content === undefined ? state.layout : showContent(state.layout, content),
    });
  }
  const { layout, keyboardMoves } = state;

  useEffect(() => {
    if (layout !== undefined) saveLayout(projectId, layout);
  }, [projectId, layout]);

  const goTo = (target: PaneContent) => {
    if (target.kind === "new") {
      void navigate({ to: "/p/$projectId/terminal/new", params: { projectId }, replace: true });
      return;
    }
    if (target.kind === "shell") {
      void navigate({
        to: "/p/$projectId/terminal/shell/$shellId",
        params: { projectId, shellId: target.shellId },
        replace: true,
      });
      return;
    }
    const { rootId, threadId } = target;
    void navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId, rootId, threadId },
      replace: true,
    });
  };

  return {
    layout,
    keyboardMoves,
    update: (change, { takesKeyboard = false } = {}) => {
      if (layout === undefined) return;
      const next = change(layout);
      if (next === layout) return;
      setState((current) => ({
        ...current,
        layout: next,
        keyboardMoves: current.keyboardMoves + (takesKeyboard ? 1 : 0),
      }));
      const target = focusedPane(next)?.content;
      if (target !== undefined && content !== undefined && !isSameContent(target, content)) {
        goTo(target);
      }
    },
    moveToSession: (paneId, moved) => {
      if (layout === undefined) return;
      setState((current) => ({ ...current, layout: setContent(layout, paneId, moved) }));
      if (paneId !== layout.focusedId || moved.kind !== "thread") return;
      void navigate({
        to: "/p/$projectId/r/$rootId/t/$threadId",
        params: { projectId, rootId: moved.rootId, threadId: moved.threadId },
        search: (search) => search,
        replace: true,
      });
    },
  };
}
