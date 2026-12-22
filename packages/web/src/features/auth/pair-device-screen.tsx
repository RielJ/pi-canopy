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
export function PairDeviceScreen({
  children,
  signedOut = false,
}: {
  children?: ReactNode;
  /** This tailnet device was signed out in Settings, so Tailscale sign-in won't let it back in. */
  signedOut?: boolean;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LinkIcon />
          </EmptyMedia>
          <EmptyTitle>Pair this device</EmptyTitle>
          <EmptyDescription>
            {signedOut ? "This device was signed out. " : ""}
            Open a pair link: the server prints one when it starts, and <code>
              bun canopy pair
            </code>{" "}
            prints a new one. Each link works once and expires after 5 minutes.
          </EmptyDescription>
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}
