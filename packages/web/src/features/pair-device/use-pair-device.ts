import { deviceSessionsKey } from "@/features/settings/sessions/queries";
import { contractRequest } from "@/lib/api/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

/**
 * Open state and the mint for one Pair a device dialog. Opening mints a fresh link with a
 * mutation, in the click handler, never a cached query: each link works once, so a reopen must
 * never show the last one. Closing drops the link and refetches the Devices list, so a phone that
 * just paired shows up.
 */
export function usePairDevice() {
  const [open, setOpenState] = useState(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const queryClient = useQueryClient();
  const mint = useMutation({
    mutationFn: () => contractRequest("createPairLink", { body: {} }),
    // The link is a credential: keep it in the cache no longer than the dialog shows it.
    gcTime: 0,
  });

  function mintLink() {
    mint.reset();
    mint.mutate();
  }

  /** Opens the dialog; `target`, the control that opened it, gets focus back on close. */
  function openFrom(target: HTMLElement | null) {
    returnTo.current = target;
    mintLink();
    setOpenState(true);
  }

  function setOpen(next: boolean) {
    setOpenState(next);
    if (next) return;
    mint.reset();
    void queryClient.invalidateQueries({ queryKey: deviceSessionsKey });
  }

  return { open, setOpen, openFrom, returnTo, mint, mintLink };
}

/**
 * Whether the link's address leads to this server, asked again for every link. Undefined while it
 * asks and when it could not ask: the code shows either way.
 */
export function usePairAddressCheck({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["pair-address"],
    queryFn: ({ signal }) => contractRequest("checkPairAddress", { signal }),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  }).data;
}

export type PairDevice = ReturnType<typeof usePairDevice>;
