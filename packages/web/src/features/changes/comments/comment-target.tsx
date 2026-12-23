import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CornerDownRightIcon } from "lucide-react";

export type TargetNode = { readonly id: string; readonly title: string };

/** The node a comment goes to. With one node to pick from there is nothing to say. */
export function CommentTarget({
  nodes,
  value,
  onChange,
}: {
  nodes: readonly TargetNode[];
  value: string;
  onChange: (id: string) => void;
}) {
  const isListed = nodes.some(({ id }) => id === value);
  if (nodes.length < 2 && isListed) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0" />
      To
      <Select value={isListed ? value : ""} onValueChange={onChange}>
        <SelectTrigger
          size="sm"
          aria-label="Send this comment to"
          className="max-w-56 min-w-0 text-xs pointer-coarse:h-11"
        >
          <SelectValue placeholder="Pick a node" />
        </SelectTrigger>
        <SelectContent>
          {nodes.map(({ id, title }) => (
            <SelectItem key={id} value={id}>
              {title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  );
}
