import { useEffect, useEffectEvent } from "react";
import type { Direction } from "./layout";
import { arePaneKeysOn } from "./panes-storage";

export type PaneKey = Direction | "zoom" | "close" | "next";

const KEYS: Readonly<Record<string, PaneKey>> = {
  h: "left",
  j: "down",
  k: "up",
  l: "right",
  z: "zoom",
  x: "close",
  n: "next",
};

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta"]);

/** After this long `Ctrl-a` is forgotten, so a letter typed later is only a letter. */
const PREFIX_MS = 2000;

/** A dialog, menu or list on top keeps its own keys. */
function isInOverlay(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']") !==
      null
  );
}

/**
 * PA-6: tmux's keys. `Ctrl-a` is held back and the next key is the command. A second `Ctrl-a` is
 * left alone, so it does what it does without panes; so is a key that is no command.
 */
export function usePaneKeys({
  enabled,
  onKey,
}: {
  enabled: boolean;
  onKey: (key: PaneKey) => void;
}): void {
  const run = useEffectEvent(onKey);
  useEffect(() => {
    if (!enabled || !arePaneKeysOn()) return;
    let prefixAt: number | undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || MODIFIERS.has(event.key)) return;
      const isAfterPrefix = prefixAt !== undefined && event.timeStamp - prefixAt < PREFIX_MS;
      prefixAt = undefined;
      const isPrefix =
        event.key === "a" && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      if (isPrefix) {
        if (isAfterPrefix || isInOverlay(event.target)) return;
        prefixAt = event.timeStamp;
      } else {
        const key = KEYS[event.key];
        if (!isAfterPrefix || key === undefined) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        run(key);
      }
      event.preventDefault();
      event.stopPropagation();
    };
    // Capture: before the message box and the editor-like widgets see the key.
    document.addEventListener("keydown", onKeyDown, { capture: true });
    return () => document.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [enabled]);
}
