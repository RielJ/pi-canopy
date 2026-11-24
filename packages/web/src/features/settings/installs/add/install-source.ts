/**
 * FR-7: the source forms a user can paste. The server parses them for real and refuses anything
 * else; the dialog only uses this to offer "Preview" instead of searching.
 */
const SOURCE_FORMS: readonly RegExp[] = [
  // owner/repo and owner/repo/skill
  /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)?$/,
  // https://github.com/owner/repo[/tree/<ref>/<path>]
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/tree\/\S+)?\/?$/,
  // npm:<name>[@<version>], including scoped names
  /^npm:(?:@[\w.-]+\/)?[\w.-]+(?:@\S+)?$/,
];

/** The accepted forms, for hints and refusals. */
export const SOURCE_FORMS_TEXT =
  "owner/repo, owner/repo/skill, https://github.com/owner/repo, or npm:<name>";

/** The trimmed text when it has the shape of a source (FR-7), else null. */
export function pastedSource(text: string): string | null {
  const trimmed = text.trim();
  return SOURCE_FORMS.some((form) => form.test(trimmed)) ? trimmed : null;
}
