/**
 * The scripted model's part in the pi-tree acceptance test
 * (`packages/server/src/app/acceptance/pi-tree.test.ts`). Each node's prompt picks its steps:
 * a brief by its exact text, a message canopy sends by how it starts (it names ids and card
 * numbers a script cannot know).
 *
 * - The HEAD proposes a build child and a discuss child that waits for it.
 * - The build child writes `a.txt`, then writes outside its worktree: the guard asks. Answered
 *   live, the same turn reports; answered after the node parked, the resume prompt reports.
 * - The discuss child calls `start_editing`, ends its turn, and once moved writes `b.txt` and
 *   reports. Landing commits what each child left.
 * - The last report makes the HEAD report to the user and message the neighbour tree's HEAD.
 * - A node told its host died says so.
 */
import type { JsonObject } from "@earendil-works/pi-ai";
import type { ScriptStep } from "./scripted-provider";

export const TREE_BRIEF = "acceptance: grow a tree";
export const BUILD_BRIEF = "acceptance: write a";
export const DISCUSS_BRIEF = "acceptance: look and edit";
export const CRASH_BRIEF = "acceptance: survive a crash";
/** The neighbour tree's title, which the HEAD messages. */
export const NEIGHBOUR_TITLE = "Neighbour";
export const NEIGHBOUR_MESSAGE = "acceptance: hello neighbour";
export const HEAD_REPORT = "Tree done: a.txt and b.txt landed.";
export const OUTSIDE_FILE = "../acceptance-outside.txt";
export const RECOVERED = "Recovered after the crash.";

const tools = (id: string, name: string, args: JsonObject): ScriptStep => ({
  kind: "tools",
  calls: [{ name, arguments: args, id }],
});
const say = (text: string, delayMs?: number): ScriptStep => ({
  kind: "text",
  text,
  ...(delayMs === undefined ? {} : { delayMs }),
});

const BY_BRIEF: Readonly<Record<string, readonly ScriptStep[]>> = {
  [TREE_BRIEF]: [
    tools("call_propose", "propose_children", {
      children: [
        { title: "Write a", brief: BUILD_BRIEF, mode: "build", owns: ["a.txt"] },
        { title: "Look", brief: DISCUSS_BRIEF, mode: "discuss", dependsOnTitles: ["Write a"] },
      ],
    }),
    say("Two children proposed."),
  ],
  [BUILD_BRIEF]: [
    tools("call_write_a", "write", { path: "a.txt", content: "a\n" }),
    tools("call_outside", "write", { path: OUTSIDE_FILE, content: "x\n" }),
    tools("call_report_a", "report", { text: "Wrote `a.txt`." }),
    say("Done."),
  ],
  [DISCUSS_BRIEF]: [tools("call_start_editing", "start_editing", {}), say("Moving.")],
  // The test kills the host while this answer is pending.
  [CRASH_BRIEF]: [say("Slow answer.", 4_000)],
};

const BY_PREFIX: readonly (readonly [string, readonly ScriptStep[]])[] = [
  // The build child's card was answered after it parked. Only an approval: a terminal tab's
  // late answer to `pick` must still get the default reply.
  [
    "The user answered the approval request",
    [tools("call_report_a", "report", { text: "Wrote `a.txt`." }), say("Done.")],
  ],
  // The discuss child moved into its worktree.
  [
    "You are now in your own worktree",
    [
      tools("call_write_b", "write", { path: "b.txt", content: "b\n" }),
      tools("call_report_b", "report", { text: "Wrote `b.txt`." }),
      say("Done."),
    ],
  ],
  [
    "[report from Look (",
    [
      tools("call_head_report", "report", { text: HEAD_REPORT }),
      tools("call_neighbour", "message_node", { to: NEIGHBOUR_TITLE, text: NEIGHBOUR_MESSAGE }),
      say("All done."),
    ],
  ],
  ["[report from Write a (", [say("Noted.")]],
  ["Your previous turn was interrupted", [say(RECOVERED)]],
];

/** The steps for a node whose newest prompt is `text`, if the acceptance test scripted it. */
export function treeScenario(text: string): readonly ScriptStep[] | undefined {
  return BY_BRIEF[text] ?? BY_PREFIX.find(([prefix]) => text.startsWith(prefix))?.[1];
}
