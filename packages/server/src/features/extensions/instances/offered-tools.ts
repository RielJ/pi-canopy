/**
 * Tree-roles FR-T5 (I23): a thread is offered a pi-extension tool only when it enabled an
 * extension that provides it. The dispatcher registers one tool per catalog tool name for every
 * thread, and Pi Durable has no per-conversation tool predicate, so the tools a thread did not
 * enable go into its stored `modelTools.remove` (`applyHiddenTools` in `@/features/runs/agent-for`). A thread's set is fixed at creation (FR-E8), so
 * the list settles after its first run; until then every tool is offered and a call to one it did
 * not enable refuses, as before.
 */
/** Which catalog extensions provide each dispatcher tool name. */
export type ToolProviders = ReadonlyMap<string, ReadonlySet<string>>;

/** The dispatcher tools no extension in `enabled` provides, sorted so equal sets compare equal. */
export function hiddenTools(providers: ToolProviders, enabled: ReadonlySet<string>): string[] {
  const hidden: string[] = [];
  for (const [name, ids] of providers) {
    if (![...ids].some((id) => enabled.has(id))) hidden.push(name);
  }
  return hidden.sort();
}
