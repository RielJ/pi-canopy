import { useEffect, useState } from "react";

/**
 * `value`, updated only after it has stayed the same for `delayMs` (FR-6). Ten lines of
 * `setTimeout`; not worth a dependency.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
