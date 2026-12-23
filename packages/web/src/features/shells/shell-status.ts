/** Where one shell's connection is. */
export type ShellStatus =
  /** Also while a lost connection comes back. */
  | { readonly kind: "connecting" }
  | { readonly kind: "not_started" }
  /** Its old output is on the screen, with a line that says what a key does (SH-5). */
  | { readonly kind: "asleep" }
  /** A key was pressed; the shell is on its way. */
  | { readonly kind: "starting" }
  | { readonly kind: "attached" }
  /** SH-8. */
  | { readonly kind: "no_tmux" }
  | { readonly kind: "failed"; readonly message: string }
  /** SH-7: this device may not open shells. */
  | { readonly kind: "off" }
  /** Closed, or ended by `exit`. */
  | { readonly kind: "ended" };
