import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The empty-state drawing for "nothing here yet": a sapling on a strip of ground, in a faint pool
 * of light. Leaves take the accent, the stem and ground take muted ink, so it follows the theme.
 * Decorative: the empty state's title says what is empty.
 */
export function Sapling({ className, ...props }: ComponentProps<"svg">) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-illustration="sapling"
      className={cn("size-16", className)}
      {...props}
    >
      <circle cx="32" cy="30" r="22" className="fill-primary/8" />
      <g data-part="ground" className="text-muted-foreground" stroke="currentColor">
        <path d="M14 50h36" strokeWidth={1.6} />
        <path d="M22 54h8M36 54h6" strokeWidth={1.2} strokeOpacity={0.6} />
        <path d="M32 50V28" strokeWidth={1.8} />
      </g>
      <g data-part="leaves" className="text-primary" stroke="currentColor" strokeWidth={1.6}>
        <path d="M32 36c-9 0-13-6-13-12 7 0 13 4 13 12Z" fill="currentColor" fillOpacity={0.22} />
        <path d="M32 30c0-9 5-14 13-14 0 8-5 14-13 14Z" fill="currentColor" fillOpacity={0.32} />
        <path d="M32 36c-4-2-7-5-9-8M32 30c3-3 6-7 8-10" strokeWidth={1} strokeOpacity={0.7} />
      </g>
    </svg>
  );
}
