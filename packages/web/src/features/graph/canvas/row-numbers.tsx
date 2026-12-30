import { useViewport } from "@xyflow/react";
import { CARD_HEIGHT, type GraphRow } from "../layout/layout";

/**
 * The row numbers (R5), in a strip of their own beside the canvas, so they never cover a card. They
 * follow the canvas up, down and in size, not sideways.
 */
export function RowNumbers({ rows }: { rows: readonly GraphRow[] }) {
  const { y, zoom } = useViewport();
  return (
    <div
      aria-hidden
      className="relative w-6 shrink-0 overflow-hidden border-r bg-background text-center font-mono text-[11px] leading-4 text-muted-foreground tabular-nums select-none"
    >
      {rows.map(({ row, y: top }) => (
        <span
          key={row}
          data-row={row}
          className="absolute inset-x-0 top-0 -mt-2"
          style={{ transform: `translateY(${y + (top + CARD_HEIGHT / 2) * zoom}px)` }}
        >
          {row}
        </span>
      ))}
    </div>
  );
}
