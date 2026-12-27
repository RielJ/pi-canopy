import { useState } from "react";

/** The first `value` seen with this `key`, so an equal value built again is the same object. */
export function useKeptValue<T>(value: T, key: string): T {
  const [kept, setKept] = useState({ key, value });
  if (kept.key === key) return kept.value;
  setKept({ key, value });
  return value;
}
