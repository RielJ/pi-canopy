import { Spinner } from "@/components/ui/spinner";

/**
 * Shown in the shell's content area while a route's chunk or the project list loads. The top bar
 * stays, because only the child route is pending. The spinner fades in after 300 ms, so a fast load
 * shows an empty area instead of a flash.
 */
export function RoutePending() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      {/* The wrapper fades: the spinner's own `animation` is its spin. */}
      <span className="flex animate-pending-in">
        <Spinner className="text-muted-foreground" />
      </span>
    </div>
  );
}
