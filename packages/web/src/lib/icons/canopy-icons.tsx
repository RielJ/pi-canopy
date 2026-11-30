import type { ComponentProps } from "react";

/**
 * pi-canopy's own icon set, drawn from its shapes (a thread, a tree of nodes, a seed, a sprout) so
 * the app stops reading as stock lucide. One grid for all of them: 24px, 1.6 stroke, round caps
 * and joins, `currentColor`. Size them with a `size-*` class like a lucide icon.
 */
type IconProps = ComponentProps<"svg">;

function Stroke({ children, ...props }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {children}
    </svg>
  );
}

/** Your turn: a node sending a signal. */
export function YourTurnIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <circle cx="12" cy="15" r="3" fill="currentColor" fillOpacity={0.25} />
      <path d="M7.6 10.4a6.2 6.2 0 0 1 8.8 0" />
      <path d="M4.6 7.4a10.4 10.4 0 0 1 14.8 0" />
    </Stroke>
  );
}

/** Threads: one thread that runs on. */
export function ThreadsIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <circle cx="4.5" cy="6" r="1.4" fill="currentColor" stroke="none" />
      <path d="M6 6h9a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h10.5" />
      <path d="M17 15.5l2.5 2.5-2.5 2.5" />
    </Stroke>
  );
}

/** Canopy: a head that forks, and a branch that waits. */
export function CanopyIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <circle cx="12" cy="4.5" r="2" />
      <circle cx="5.5" cy="12" r="2" />
      <circle cx="18.5" cy="12" r="2" />
      <circle cx="18.5" cy="19.5" r="2" />
      <path d="M12 6.5c0 2.5-6.5 1.6-6.5 3.5" />
      <path d="M12 6.5c0 2.5 6.5 1.6 6.5 3.5" />
      <path d="M18.5 14v3.5" />
    </Stroke>
  );
}

/** Seeds: a task, which a thread grows from. */
export function SeedIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <path d="M12 3c4 4.2 6 7.6 6 10.6a6 6 0 0 1-12 0C6 10.6 8 7.2 12 3z" />
      <path d="M9.4 14l2 2 3.6-4.2" />
    </Stroke>
  );
}

/** Grow: a sprout, a feature talked through until it has a plan. */
export function GrowIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <path d="M12 21v-8.5" />
      <path d="M12 13.5C12 9.6 9.2 7.5 5 7.5c0 4 2.8 6 7 6z" />
      <path d="M12 11c0-3.6 2.6-6 7-6 0 4-2.8 6-7 6z" />
    </Stroke>
  );
}

/** Plant a root: a seedling with a plus. */
export function PlantIcon(props: IconProps) {
  return (
    <Stroke {...props}>
      <path d="M12 21v-7" />
      <path d="M12 14c0-3.2-2.3-5-5.6-5 0 3.3 2.3 5 5.6 5z" />
      <path d="M4 21h16" />
      <path d="M17 4v6M14 7h6" />
    </Stroke>
  );
}

/** The product mark: a root that forks into three branches. Buds take the accent. */
export function CanopyMark(props: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56" aria-hidden {...props}>
      <g fill="none" stroke="var(--muted-foreground)" strokeWidth={3} strokeLinecap="round">
        <path d="M28 46C28 34 13 30 13 20" />
        <path d="M28 46C28 34 28 26 28 14" />
        <path d="M28 46C28 34 43 30 43 20" />
      </g>
      <circle
        cx="28"
        cy="47"
        r="4"
        fill="var(--background)"
        stroke="var(--foreground)"
        strokeWidth={3}
      />
      <circle cx="13" cy="18" r="6" fill="var(--primary)" />
      <circle cx="28" cy="11" r="6" fill="var(--primary)" />
      <circle cx="43" cy="18" r="6" fill="var(--primary)" />
    </svg>
  );
}
