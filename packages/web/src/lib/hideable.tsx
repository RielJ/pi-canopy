import {
  Activity,
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Says whether the `Hideable` around it, or one further out, is hidden. */
const HiddenContext = createContext<(() => boolean) | undefined>(undefined);

/**
 * `Activity` whose menus, sheets and dialogs close when it hides. `Activity` keeps their state, so
 * without this one left open would be open again, and block the page, when it shows.
 */
export function Hideable({ isShown, children }: { isShown: boolean; children: ReactNode }) {
  const isOuterHidden = use(HiddenContext);
  const isOwnHidden = useRef(!isShown);
  // Set before the children's passive effects are cleaned up, which is where they read it. It does
  // not run when an outer `Hideable` hides in the same commit, so that one is asked too.
  useLayoutEffect(() => {
    isOwnHidden.current = !isShown;
  }, [isShown]);
  const isHidden = useCallback(
    () => isOwnHidden.current || isOuterHidden?.() === true,
    [isOuterHidden],
  );
  return (
    <HiddenContext value={isHidden}>
      <Activity mode={isShown ? "visible" : "hidden"}>{children}</Activity>
    </HiddenContext>
  );
}

type OverlayProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * For the root of a menu, sheet or dialog: closes it when the `Hideable` around it hides. Returns
 * the root's `key`, which changes then, so it is gone at once instead of animating out on return;
 * and its `onOpenChange`.
 */
export function useCloseOnHide({ open, defaultOpen = false, onOpenChange }: OverlayProps) {
  const isHidden = use(HiddenContext);
  const [key, setKey] = useState(0);
  const isOpen = useRef(open ?? defaultOpen);
  const onChange = useRef(onOpenChange);
  useEffect(() => {
    onChange.current = onOpenChange;
    if (open !== undefined) isOpen.current = open;
  }, [open, onOpenChange]);
  useEffect(
    () => () => {
      // Also runs on unmount and when StrictMode replays effects: those close nothing.
      if (isHidden?.() !== true || !isOpen.current) return;
      isOpen.current = false;
      onChange.current?.(false);
      setKey((current) => current + 1);
    },
    [isHidden],
  );
  return {
    key,
    onOpenChange: (next: boolean) => {
      if (open === undefined) isOpen.current = next;
      onOpenChange?.(next);
    },
  };
}
