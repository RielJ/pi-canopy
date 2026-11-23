import { Spinner } from "@/components/ui/spinner";

/**
 * Shown in the shell's content area while a route's chunk loads, so the area is never blank. The
 * shell's top bar stays, because only the child route is pending.
 */
export function RoutePending() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <Spinner className="text-muted-foreground" />
    </div>
  );
}
