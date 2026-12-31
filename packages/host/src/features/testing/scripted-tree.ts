/**
 * The scripted model's part in the browser journeys that grow a tree. Each
 * node's prompt picks its steps: a brief by its exact text, a message canopy sends by how it starts
 * (it names ids a script cannot know).
 *
 * `pi-tree`:
 * - The HEAD proposes a build child and a discuss child that waits for it.
 * - The build child writes `a.txt`, then writes outside its worktree: the guard must ask. Answered
 *   live, the same turn reports; answered after the node parked, the resume prompt reports.
 * - The discuss child calls `start_editing`, ends its turn, and once moved writes `b.txt` and
 *   reports. Landing commits what each child left.
 * - The last report makes the HEAD answer the user.
 *
 * `graft`: the tree of `pi-tree` under a chat that moved to Build, so the work lands on its branch.
 *
 * `lineage`: the HEAD proposes three children, two of which stay drafts while they wait.
 *
 * `hand-over`: the HEAD proposes two children, one of which waits for one thing from the other. The
 * first hands it over when the user says so.
 *
 * `separate`: the HEAD proposes two sessions. Each commits its file. The HEAD hears that the first
 * was merged, then that the second was closed, and proposes that everything is finished.
 *
 * `scroll`: the HEAD proposes four leads, each of which adds ten agents, for a session list longer
 * than a phone.
 *
 * `always-allow`: two reads, one after the other, in a folder outside the worktree.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { ScriptStep } from "./scripted-provider";

const BUILD_BRIEF = "scripted: write a";
const DISCUSS_BRIEF = "scripted: look and edit";
const SEARCH_BRIEF = "scripted: build search";
const EXPORT_BRIEF = "scripted: build export";

/** Outside canopy's data folder too: the guard refuses a write there, and asks about this one. */
const OUTSIDE_FILE = join(tmpdir(), "acceptance-outside.txt");

/** Made by the journey `always-allow`. */
const OUTSIDE_DOCS = join(tmpdir(), "acceptance-docs");

const tools = (id: string, name: string, args: JsonObject): ScriptStep => ({
  kind: "tools",
  calls: [{ name, arguments: args, id }],
});
const say = (text: string): ScriptStep => ({ kind: "text", text });

/** Its own branch holds the file once it is done. */
const buildsFile = (name: string): readonly ScriptStep[] => [
  tools(`call_write_${name}`, "write", { path: `${name}.txt`, content: `${name}\n` }),
  tools(`call_commit_${name}`, "bash", {
    command: `git add ${name}.txt && git -c user.name=verify -c user.email=verify@example.com commit -qm "Add ${name}"`,
  }),
  say(`Committed ${name}.txt.`),
];

const LEAD_BRIEF = "scripted: lead ten agents";
/** The first answers "ok" without a report, so the nine that wait for it stay drafts. */
const TEN_AGENTS = Array.from({ length: 10 }, (_, index) => ({
  title: `Agent ${index + 1}`,
  brief: "scripted: one of many",
  mode: "discuss",
  ...(index === 0 ? {} : { after: "Agent 1" }),
}));

const BY_BRIEF: Readonly<Record<string, readonly ScriptStep[]>> = {
  "core: grow a tree": [
    tools("call_propose", "propose_children", {
      children: [
        { title: "Write a", brief: BUILD_BRIEF, mode: "build", owns: ["a.txt"] },
        { title: "Look", brief: DISCUSS_BRIEF, mode: "discuss", after: "Write a" },
      ],
    }),
    say("Two children proposed."),
  ],
  // Part 1 starts and answers "ok" without a report, so parts 2 and 3 stay drafts. Part 2 also
  // waits on part 3: without part 1 it still has one wait, and does not start.
  "core: plan a lineage": [
    tools("call_propose", "propose_children", {
      children: [
        { title: "Faux part 1", brief: "scripted: part 1", mode: "discuss" },
        {
          title: "Faux part 2",
          brief: "scripted: part 2",
          mode: "discuss",
          after: "Faux part 3",
          waitsFor: [{ node: "Faux part 1", need: "its answer" }],
        },
        {
          title: "Faux part 3",
          brief: "scripted: part 3",
          mode: "discuss",
          after: "Faux part 1",
        },
      ],
    }),
    say("Three children proposed."),
  ],
  "core: hand one thing over": [
    tools("call_propose", "propose_children", {
      children: [
        { title: "Colours", brief: "scripted: pick colours", mode: "discuss" },
        {
          title: "Page",
          brief: "scripted: use the red",
          mode: "discuss",
          independent: true,
          waitsFor: [{ node: "Colours", need: "the red", until: "handed_over" }],
        },
      ],
    }),
    say("Two children proposed."),
  ],
  "core: hand the red over": [
    tools("call_hand_over", "hand_over", { to: "Page", text: "It is #c00." }),
    say("Handed over."),
  ],
  "scroll: many agents": [
    tools("call_propose", "propose_children", {
      children: [1, 2, 3, 4].map((lead) => ({
        title: `Lead ${lead}`,
        brief: LEAD_BRIEF,
        mode: "discuss",
        lead: true,
      })),
    }),
    say("Four leads proposed."),
  ],
  [LEAD_BRIEF]: [
    tools("call_propose_ten", "propose_children", { children: TEN_AGENTS }),
    say("Ten agents added."),
  ],
  "core: build two features": [
    tools("call_sessions", "start_sessions", {
      sessions: [
        { title: "Search", brief: SEARCH_BRIEF },
        { title: "Export", brief: EXPORT_BRIEF },
      ],
      reason: "Search and export share no files.",
    }),
    say("Two sessions proposed."),
  ],
  "core: read outside": [
    tools("call_read_one", "read", { path: join(OUTSIDE_DOCS, "one.md") }),
    tools("call_read_two", "read", { path: join(OUTSIDE_DOCS, "two.md") }),
    say("Read both files."),
  ],
  [SEARCH_BRIEF]: buildsFile("search"),
  [EXPORT_BRIEF]: buildsFile("export"),
  [BUILD_BRIEF]: [
    tools("call_write_a", "write", { path: "a.txt", content: "a\n" }),
    tools("call_outside", "write", { path: OUTSIDE_FILE, content: "x\n" }),
    tools("call_report_a", "report", { result: "done", text: "Wrote `a.txt`." }),
    say("Done."),
  ],
  [DISCUSS_BRIEF]: [tools("call_start_editing", "start_editing", {}), say("Moving.")],
};

const BY_PREFIX: readonly (readonly [string, readonly ScriptStep[]])[] = [
  // The build child's card was answered after it parked. Only an approval: a terminal tab's
  // late answer to `pick` must still get the default reply.
  [
    "[canopy] The user approved ",
    [tools("call_report_a", "report", { result: "done", text: "Wrote `a.txt`." }), say("Done.")],
  ],
  // `restart`: the only journey whose session builds in the project folder.
  [
    "[canopy] The user chose the project folder",
    [
      tools("call_outside", "write", { path: "../restart-outside.txt", content: "approved\n" }),
      say("Wrote it outside."),
    ],
  ],
  ['[canopy] The session "Search" you started was merged', [say("Search is merged.")]],
  [
    '[canopy] The session "Export" you started was abandoned',
    [
      tools("call_complete", "propose_complete", { summary: "Search and export are **done**." }),
      say("Confirm it when you are happy."),
    ],
  ],
  // The discuss child moved into its worktree.
  [
    "[canopy] You are now in your own worktree",
    [
      tools("call_write_b", "write", { path: "b.txt", content: "b\n" }),
      tools("call_report_b", "report", { result: "done", text: "Wrote `b.txt`." }),
      say("Done."),
    ],
  ],
  ['[report from 2A "Look" (', [say("Tree done: a.txt and b.txt landed. All done.")]],
  ['[report from 1A "Write a" (', [say("Noted.")]],
];

/** Canopy puts the reports a node waited for below its brief. */
const REPORTS_BELOW_BRIEF = "\n\n[canopy] What the nodes you build on reported:";

/** The steps for a node whose newest prompt is `text`, if a tree journey scripted it. */
export function treeScenario(text: string): readonly ScriptStep[] | undefined {
  const [brief = text] = text.split(REPORTS_BELOW_BRIEF, 1);
  // Canopy's notes sit above what the user wrote, such as the one to a chat that moved to Build.
  const belowNotes = brief.split("\n\n").at(-1) ?? brief;
  // A HEAD that moved for its split only waits; the same move tells a discuss child to edit.
  if (text.startsWith("[canopy] ") && text.includes("The user approved the split")) {
    return [say("The agents started.")];
  }
  return (
    BY_BRIEF[brief] ??
    BY_BRIEF[belowNotes] ??
    BY_PREFIX.find(([prefix]) => text.startsWith(prefix))?.[1]
  );
}
