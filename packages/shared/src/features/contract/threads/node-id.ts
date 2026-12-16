/** A pi node's id: `pt_` and a uuid. Durable thread ids are decimal. */
export const PI_NODE_ID_PATTERN = /^pt_[0-9a-f-]{36}$/;

/** True when a thread id names a pi node, so its tree runs on pi. */
export function runsOnPi(threadId: string): boolean {
  return PI_NODE_ID_PATTERN.test(threadId);
}
