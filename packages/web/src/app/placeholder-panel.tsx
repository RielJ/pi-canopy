import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import type { ReactNode } from "react";

/** Stand-in for a screen a later milestone builds. */
export function PlaceholderPanel({
  title,
  milestone,
  children,
}: {
  title: string;
  milestone: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-1 items-center justify-center p-4 sm:p-6">
      <Empty className="max-w-md border">
        <EmptyHeader>
          <EmptyTitle className="flex items-center gap-2">
            {title}
            <Badge variant="outline">{milestone}</Badge>
          </EmptyTitle>
          <EmptyDescription>{children}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}
