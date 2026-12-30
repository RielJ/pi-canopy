import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { nodeTag, tagAndTitle } from "@/features/threads/node-tag";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { useId, useState } from "react";
import { toast } from "sonner";
import type { BranchRef } from "./actions-context";
import { lineAfter, moveTargets, nodesAfter } from "./node-places";
import { useMoveNode } from "./queries";

/** The radio value of "after none". */
const NONE = "none";

/**
 * "Move after…" for a node that has not started: the nodes with the same lead, and whether the ones
 * after it move along. A refusal shows here and keeps the choice.
 */
export function MoveAfterDialog({
  branch,
  rootId,
  open,
  onOpenChange,
}: {
  branch: BranchRef;
  rootId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const graph = useGraphSubscription(rootId);
  const byId = useGraphState(graph, (state) => state.nodes);
  const loaded = useGraphState(graph, (state) => state.loaded);
  const move = useMoveNode();
  const requestId = useRequestId();
  const id = useId();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [only, setOnly] = useState(false);

  const node = byId.get(branch.id);
  const nodes = [...byId.values()];
  const targets = node === undefined ? [] : moveTargets(nodes, node);
  const following = nodesAfter(nodes, branch.id);
  // They move along, so it cannot come after one of them unless they stay.
  const behind = new Set(only ? [] : lineAfter(nodes, branch.id).map((other) => other.id));
  const isFirst = node !== undefined && node.afterId === undefined;
  // The tree can change while this is open, so only a choice that still shows counts.
  const isOffered =
    picked === NONE
      ? !isFirst
      : targets.some((other) => other.id === picked && !behind.has(other.id));
  const choice = isOffered ? picked : undefined;

  const confirm = () => {
    if (choice === undefined) return;
    const body = {
      to: { afterId: choice === NONE ? null : choice },
      ...(only && following.length > 0 ? { only } : {}),
    };
    move.mutate(
      { threadId: branch.id, ...body, requestId: requestId(body) },
      {
        onSuccess: () => {
          onOpenChange(false);
          toast(`Moved “${branch.title}”`);
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-pretty wrap-anywhere">Move “{branch.title}”</DialogTitle>
          <DialogDescription>
            It starts when the node it comes after is done. Its ID stays the same.
          </DialogDescription>
        </DialogHeader>
        {loaded ? (
          <RadioGroup
            aria-label="Comes after"
            value={choice ?? ""}
            onValueChange={(value) => {
              setPicked(value);
              move.reset();
            }}
            className="max-h-72 gap-0 overflow-y-auto py-1"
          >
            {isFirst ? null : (
              <Choice id={`${id}-none`} value={NONE}>
                After no other node
              </Choice>
            )}
            {targets.map((other) => (
              <Choice
                key={other.id}
                id={`${id}-${other.id}`}
                value={other.id}
                disabled={behind.has(other.id)}
              >
                <span className="shrink-0 font-mono text-muted-foreground">{nodeTag(other)}</span>{" "}
                <span dir="auto" className="min-w-0 wrap-anywhere">
                  {other.title}
                </span>
              </Choice>
            ))}
          </RadioGroup>
        ) : (
          <Spinner />
        )}
        {following.length === 0 ? null : (
          <Field orientation="horizontal">
            <Checkbox
              id={`${id}-only`}
              checked={only}
              onCheckedChange={(checked) => {
                setOnly(checked === true);
                move.reset();
              }}
            />
            <FieldLabel htmlFor={`${id}-only`} className="font-normal wrap-anywhere">
              {following.length === 1
                ? `Leave ${following.map(tagAndTitle).join("")} where it is`
                : `Leave the ${following.length} nodes after it where they are`}
            </FieldLabel>
          </Field>
        )}
        {move.isError ? (
          <p role="alert" className="text-sm text-pretty wrap-anywhere text-destructive">
            {errorMessage(move.error)}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button disabled={choice === undefined || move.isPending} onClick={confirm}>
            {move.isPending ? <Spinner data-icon="inline-start" /> : null}
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Choice({
  id,
  value,
  disabled = false,
  children,
}: {
  id: string;
  value: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Field orientation="horizontal" data-disabled={disabled} className="min-h-9 px-1">
      <RadioGroupItem id={id} value={value} disabled={disabled} />
      <FieldLabel htmlFor={id} className="min-w-0 flex-1 gap-2 py-1.5 font-normal">
        {children}
      </FieldLabel>
    </Field>
  );
}
