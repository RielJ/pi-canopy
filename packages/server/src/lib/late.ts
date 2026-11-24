/**
 * A value that exists only after the Harness opens. Features build their services in `routes`
 * (they need the open Harness), but tools and extensions that call those services are registered
 * before it opens. A `Late` cell is the one seam between the two: `set` once in `routes`, `get`
 * at call time.
 */
export type Late<T> = {
  /** Stores the value. Throws on a second call: a service is built once per server. */
  set(value: T): void;
  /** The value. Throws when read before `set`, naming the cell. */
  get(): T;
  /** The value, or `undefined` before `set`. For callers that work either way (e.g. `close`). */
  peek(): T | undefined;
};

export function late<T>(label: string): Late<T> {
  let cell: { readonly value: T } | undefined;
  return {
    set(value) {
      if (cell !== undefined) throw new Error(`${label} is already set`);
      cell = { value };
    },
    get() {
      if (cell === undefined)
        throw new Error(`${label} is not ready: read before the Harness opened`);
      return cell.value;
    },
    peek: () => cell?.value,
  };
}
