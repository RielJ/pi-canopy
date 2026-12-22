/**
 * pi packages that pi-canopy runs its own version of. Loading the real extension as well would
 * double its effect: the caveman text twice in the prompt, recall tools that read pi's session
 * files instead of the thread (pi-canopy's `recall` and `vcc_recall` read Durable entries), a
 * second `ask_user`. So a thread never loads one, whatever its switch says, and Settings shows
 * what runs instead.
 *
 * Keyed by npm package name; the extension id of a package is `package:<scope>:npm:<name>[@version]`.
 */
const BUILT_IN: Readonly<Record<string, string>> = {
  "@tomooshi/caveman-milk-pi":
    "pi-canopy's caveman section, in the mode from ~/.config/caveman-milk-pi.json",
  "@tomooshi/condensed-milk-pi": "pi-canopy's output filters, masking and the recall tool",
  "@sting8k/pi-vcc": "pi-canopy's compaction summaries and the vcc_recall tool",
  "@juicesharp/rpiv-ask-user-question": "pi-canopy's ask_user tool",
};

const NPM_PACKAGE = /:npm:(@[^/@]+\/[^@]+|[^@]+)(?:@[^@]*)?$/;

/** What pi-canopy runs in place of the extension with `id`, or undefined when it loads normally. */
export function builtInReplacement(id: string): string | undefined {
  const name = NPM_PACKAGE.exec(id)?.[1];
  return name === undefined ? undefined : BUILT_IN[name];
}
