import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { SlashCommand, SlashCommands } from "./skill-picker";

/** The harness's command list changes only when its extensions do. */
const LIST_STALE_MS = 5 * 60_000;

/**
 * The composer's `/` list for a main session: the commands of the pi it runs on, then what pi's own
 * screen does and canopy has a control for. Loads the first time `/` is typed, which wakes a
 * sleeping session: a message is about to follow.
 */
export function useSessionCommands({
  threadId,
  onModel,
}: {
  threadId: string;
  /** Opens the model picker. */
  onModel: () => void;
}): SlashCommands {
  const [wanted, setWanted] = useState(false);
  const { data, error } = useQuery({
    queryKey: ["threadCommands", threadId],
    queryFn: ({ signal }) =>
      contractRequest("threadCommands", { params: { id: threadId }, signal }).then(
        (response) => response.commands,
      ),
    enabled: wanted,
    staleTime: LIST_STALE_MS,
  });
  const compact = useMutation({
    mutationFn: () => contractRequest("compact", { params: { id: threadId }, body: {} }),
    onSuccess: () => toast.success("Context compacted"),
    onError: (failure) => toast.error(`Couldn't compact: ${errorMessage(failure)}`),
  });
  const load = useCallback(() => setWanted(true), []);
  const controls: SlashCommand[] = [
    { name: "model", tag: "built-in", description: "Pick the model", run: onModel },
    {
      name: "compact",
      tag: "built-in",
      description: "Compact the context",
      run: () => compact.mutate(),
    },
  ];
  return {
    items:
      data === undefined
        ? undefined
        : [...data.map(({ source, ...command }) => ({ ...command, tag: source })), ...controls],
    error,
    load,
  };
}
