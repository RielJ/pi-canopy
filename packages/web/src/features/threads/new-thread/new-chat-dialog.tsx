import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CreateTreeResponse } from "@pi-canopy/shared/tree/tree-routes";
import { NewChatForm } from "./new-chat-form";

/**
 * New chat (W1): a dialog that holds only the new-thread composer. The chat starts in the active
 * project's repo; the server titles it from the first message. The base branch is the checked-out
 * one unless the user picks another. After the create it opens the new HEAD chat, or hands the
 * root to `onCreated` instead (the graph's New root).
 */
export function NewChatDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs after a root is created, instead of opening its HEAD chat. */
  onCreated?: (root: CreateTreeResponse) => void;
}) {
  const close = (next: boolean) => onOpenChange(next);
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New chat</DialogTitle>
          <DialogDescription className="sr-only">
            Start a chat in this project's repo. The first message names it.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a closed dialog forgets the draft and the last error. */}
        {open ? (
          <NewChatForm
            label="New chat"
            placeholder="What should this chat work on?"
            hint="Send starts the chat in Discuss. Its first line becomes the title."
            onDone={() => close(false)}
            onCreated={onCreated}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
