import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { QrCodeIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Shown when this device has no session: the only way in is the server's pair link (spec §8). */
export function PairDeviceScreen({ children }: { children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <QrCodeIcon />
          </EmptyMedia>
          <EmptyTitle>Pair this device</EmptyTitle>
          <EmptyDescription>
            Open the pair link that the pi-canopy server printed in its terminal, or scan its QR
            code. Run <code className="font-mono text-foreground">pi-canopy pair</code> to print a
            new link.
          </EmptyDescription>
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}
