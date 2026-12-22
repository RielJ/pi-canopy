/**
 * pi packages on the deny list that pi-canopy runs its own version of: loading the real one as well
 * would give the agent a second `ask_user`. Settings shows what runs instead.
 *
 * Keyed by npm package name; the extension id of a package is `package:<scope>:npm:<name>[@version]`.
 */
const BUILT_IN: Readonly<Record<string, string>> = {
  "@juicesharp/rpiv-ask-user-question": "pi-canopy's ask_user tool",
};

const NPM_PACKAGE = /:npm:(@[^/@]+\/[^@]+|[^@]+)(?:@[^@]*)?$/;

/** What pi-canopy runs in place of the extension with `id`, or undefined when nothing does. */
export function builtInReplacement(id: string): string | undefined {
  const name = NPM_PACKAGE.exec(id)?.[1];
  return name === undefined ? undefined : BUILT_IN[name];
}
