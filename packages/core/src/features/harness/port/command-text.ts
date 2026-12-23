/**
 * `/name` at the very start of a message, alone or before a space: what a harness may run as a slash
 * command or expand as a skill. A path (`/src/a.ts`) is not one. Text put before it would hide it.
 */
const COMMAND = /^\/[\w:.-]+(?=\s|$)/;

export function isCommandText(text: string): boolean {
  return COMMAND.test(text);
}
