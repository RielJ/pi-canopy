import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LinkIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Shown when this device has no session: the only way in is the server's pair link (spec §8). */
export function PairDeviceScreen({ children }: { children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LinkIcon />
          </EmptyMedia>
          <EmptyTitle>Pair this device</EmptyTitle>
          <EmptyDescription>
            Open the pair link that the pi-canopy server printed in its terminal when it started.
            Each link works once and expires after 5 minutes. Restart the server to get a new one.
          </EmptyDescription>
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}
