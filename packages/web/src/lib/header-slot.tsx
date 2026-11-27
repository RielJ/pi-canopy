import { createContext, use, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A slot in the app header that a page fills with its own controls, so a page toolbar shares the
 * header's row instead of taking a row of its own. The shell renders {@link HeaderSlotProvider}
 * around the header and the page and puts {@link HeaderSlotTarget} in the header; a page wraps its
 * controls in {@link HeaderSlot}.
 */
type SlotState = {
  target: HTMLElement | null;
  setTarget(target: HTMLElement | null): void;
};

const SlotContext = createContext<SlotState | null>(null);

export function HeaderSlotProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  return <SlotContext value={{ target, setTarget }}>{children}</SlotContext>;
}

/** Where {@link HeaderSlot} content lands. Pass the layout classes; it adds none of its own. */
export function HeaderSlotTarget({ className }: { className?: string }) {
  const slot = use(SlotContext);
  return <div ref={slot?.setTarget} data-header-slot className={className} />;
}

/**
 * Renders `children` in the header slot. Without a provider (a page rendered on its own, as in
 * some tests) it renders them in place, so the controls never disappear. While the target is
 * still mounting it renders nothing for that one commit.
 */
export function HeaderSlot({ children }: { children: ReactNode }) {
  const slot = use(SlotContext);
  if (slot === null) return children;
  if (slot.target === null) return null;
  return createPortal(children, slot.target);
}
