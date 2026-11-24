import { useRef } from "react";

/**
 * One `requestId` per distinct submission (spec §5.4): resubmitting the same values after a
 * failure reuses it, so the server runs the action once; any edit gets a new one.
 */
export function useRequestId(): (values: unknown) => string {
  const last = useRef<{ key: string | undefined; id: string } | null>(null);
  return (values) => {
    // `JSON.stringify(undefined)` is undefined, so compare against the stored entry, not its key.
    const key = JSON.stringify(values);
    if (last.current === null || last.current.key !== key) {
      last.current = { key, id: crypto.randomUUID() };
    }
    return last.current.id;
  };
}
