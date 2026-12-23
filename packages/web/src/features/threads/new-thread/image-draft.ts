import { checkFiles, readFiles, type Attachment } from "@/features/chat/composer/attachments";
import { useCallback, useRef, useState } from "react";

/**
 * The images picked for a Start (FR-34), with the last reason one was turned away. The checks and
 * the reading are the chat composer's (`checkFiles`, `readFiles`); `count` reserves room for files
 * still being read, so a second drop can't pass the per-message limit.
 */
export function useImageDraft() {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [error, setError] = useState<string | undefined>();
  const count = useRef(0);

  const add = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    const checked = checkFiles(files, count.current);
    count.current += checked.accepted.length;
    void readFiles(checked.accepted).then(({ added, errors }) => {
      count.current -= checked.accepted.length - added.length;
      setAttachments((current) => [...current, ...added]);
      const all = [...checked.errors, ...errors];
      setError(all.length === 0 ? undefined : all.join(" "));
    });
  }, []);
  const remove = useCallback((id: string) => {
    count.current = Math.max(0, count.current - 1);
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
    setError(undefined);
  }, []);

  return { attachments, error, add, remove };
}
