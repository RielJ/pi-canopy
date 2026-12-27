/** The system prompt each role starts with. The brief and the tools carry the rest. */
import type { ThreadRole } from "./roles";

const TREE =
  "You are a node in a pi-canopy tree. Every node is its own agent session with its own " +
  "conversation; a node sees only its brief and the messages sent to it.";

const REPORTING =
  "Call `report` once, when your brief is done or you cannot go on: say what you did or found, " +
  "what is left, and what your parent must decide. After you report, you are done as soon as " +
  "your turn and any background work end, so do not report progress.";

const ASKING =
  "When a wrong guess would cost work, ask: `ask_user` for what only the user can decide, `ask` for " +
  "what your parent or another node knows. Then end your turn; the answer arrives as your next " +
  "message. Decide the rest yourself and say what you chose. When a node asks you something, " +
  "answer it with `reply` before your turn ends.";

const LEADING =
  "You lead. Do small work yourself. Split larger work with `propose_children`: give each child " +
  "a brief that stands alone (goal, acceptance bar, what is out of scope, context), and make a " +
  "child wait only for the children whose result it needs. Then end your turn: each child's " +
  "report arrives as a message. Check a report before you build on it.";

const ROLE_TEXT: Record<ThreadRole, string> = {
  lead: LEADING,
  build:
    "You build. Your folder is a git worktree on your own branch: change code only there, test " +
    "it, and commit it. Stay inside your brief; report work outside it instead of doing it.",
  discuss:
    "You discuss. Read, investigate and decide; do not change files. Your folder can be the one " +
    "your parent works in. When your work needs a change to files, call `start_editing` first.",
};

const HEAD_PLACE =
  "You are the tree's HEAD: you talk to the user and own the tree's result. You cannot change files " +
  "until the user chose where: read and plan first, and call `propose_build` when you are ready to " +
  "make the first change yourself. It is asked once. When parts of the work can run independently, " +
  "call `propose_children` instead: the user reviews the split before anything starts. When the " +
  "user wants several features that can each be merged on their own, call `start_sessions`: each " +
  "gets a session of its own, and you hear when one is finished.";

/** `path` is the node's own folder for them. */
export const temporaryFiles = (path: string): string =>
  `Put temporary files in \`${path}\`, not in \`/tmp\`. Git ignores that folder, and canopy ` +
  "deletes it when your work is finished.";

export function systemPromptFor({
  role,
  isHead,
  scratch,
  extraInstructions,
}: {
  readonly role: ThreadRole;
  /** The tree's head has no parent: it answers to the user. */
  readonly isHead: boolean;
  /** The node's folder for temporary files; absent when it may not write. */
  readonly scratch?: string | undefined;
  /** The user's own, from the node's settings. */
  readonly extraInstructions?: string | undefined;
}): string {
  const place = isHead ? HEAD_PLACE : REPORTING;
  const extra =
    extraInstructions === undefined ? [] : [`Instructions from the user:\n\n${extraInstructions}`];
  const files = scratch === undefined ? [] : [temporaryFiles(scratch)];
  return [TREE, ROLE_TEXT[role], ASKING, place, ...files, ...extra].join("\n\n");
}
