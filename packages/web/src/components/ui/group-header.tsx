/**
 * The heading over a group of rows on a list page (Tracker, Next): the group's name and how many
 * rows it holds. Spacing below it comes from the parent's `gap`, so give the section `gap-2`.
 */
export function GroupHeader({ id, label, count }: { id: string; label: string; count: number }) {
  return (
    <h2 id={id} className="flex items-baseline gap-2 px-1 text-sm font-semibold">
      {label}
      <span className="text-xs font-normal text-muted-foreground tabular-nums">{count}</span>
    </h2>
  );
}
