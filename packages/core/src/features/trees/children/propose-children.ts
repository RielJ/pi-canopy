/**
 * `propose_children`: a lead adds children below itself. A head's split goes to the user first
 * (`build-choice/propose-build.ts`); any other lead's children are written, and the ready ones
 * started, with the call.
 */
import type { ChildTasks } from "@/features/tasks/child-tasks";
import type { BuildChoices } from "../build-choice/propose-build";
import type { ThreadRecords } from "../records/thread-records";
import { defineLoadingTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { addChildren, checkChildren, doneWhenWarning } from "./add-children";
import { ProposeChildrenArgsSchema, ProposeProfiledChildrenArgsSchema } from "./child-args";
import { askPlace, linkChildren } from "./child-links";
import type { ChildSettings } from "./child-settings";
import { isAwaited } from "./child-state";
import type { ChildScheduler } from "./scheduler";
import { readSubtree } from "./subtree";

export function createProposeChildrenTool({
  records,
  scheduler,
  settings,
  buildChoices,
  tasks,
  hasProfiles,
}: {
  records: ThreadRecords;
  scheduler: ChildScheduler;
  settings: ChildSettings;
  buildChoices: Pick<BuildChoices, "askSplit">;
  tasks: ChildTasks;
  /** Whether the harness has agent definitions; without them the tool has no `profile`. */
  hasProfiles: boolean;
}): NodeTool {
  return defineLoadingTool({
    name: "propose_children",
    description:
      "Split your work into child nodes below you. Each child gets its brief as its first " +
      "message and starts as soon as the nodes it waits for are done, up to " +
      "the project's build limit at a time. When you are the HEAD, the user reviews the split " +
      "first and can change it. Children report back when done; end your turn after this call to " +
      "wait for them.",
    args: hasProfiles ? ProposeProfiledChildrenArgsSchema : ProposeChildrenArgsSchema,
    async load({ children }, threadId) {
      const loaded = await settings.load(children, threadId);
      if (!loaded.ok) return loaded;
      const profiles = hasProfiles ? await settings.profileNames(threadId) : [];
      return { ok: true, value: { runSettings: loaded.value, profiles } };
    },
    execute({ children: proposed, reason }, { threadId, key }, { runSettings, profiles }) {
      const tree = readSubtree({ records, editorId: threadId });
      if (!tree.ok) return toolError(tree.error);
      const { editor, members } = tree.value;
      const linked = linkChildren(tree.value, proposed);
      if (!linked.ok) return toolError(linked.error);
      const children = linked.value;
      const checked = checkChildren({ records, editorId: threadId, children });
      if (!checked.ok) return toolError(checked.error);
      const refusal = tasks.refusal(threadId, children);
      if (refusal !== undefined) return toolError(refusal);
      const hasChildren = members.some(
        (node) => node.parentId === editor.id && isAwaited(node) && node.lifecycle !== "dropped",
      );
      const place = askPlace(hasChildren, proposed);
      if (place !== undefined) return toolError(place);
      const asked = buildChoices.askSplit({
        threadId,
        key,
        reason,
        children,
        runSettings,
        profiles,
      });
      if (asked !== undefined) return asked;
      const added = addChildren({
        records,
        scheduler,
        tasks,
        editorId: threadId,
        children,
        runSettings,
      });
      if (!added.ok) return toolError(added.error);
      const { treeId } = editor;
      const warning = doneWhenWarning(children);
      return {
        ...toolText(warning === undefined ? added.value : `${added.value}\n${warning}`),
        afterCommit: async () => scheduler.kick(treeId),
      };
    },
  });
}
