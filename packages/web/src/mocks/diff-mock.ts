import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { mockError, mockRoute } from "./mock-route";

/** A small patch with every kind of change, so the Files tab shows a full tree in the mock app. */
const MOCK_PATCH = `diff --git a/packages/web/src/features/trip-editor/trip-editor.tsx b/packages/web/src/features/trip-editor/trip-editor.tsx
index 1111111..2222222 100644
--- a/packages/web/src/features/trip-editor/trip-editor.tsx
+++ b/packages/web/src/features/trip-editor/trip-editor.tsx
@@ -1,4 +1,5 @@
 import { useState } from "react";
-import { Button } from "@/components/ui/button";
+import { Button } from "@/components/ui/button";
+import { Input } from "@/components/ui/input";
 
 export function TripEditor() {
diff --git a/packages/web/src/features/trip-editor/stops.ts b/packages/web/src/features/trip-editor/stops.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/packages/web/src/features/trip-editor/stops.ts
@@ -0,0 +1,3 @@
+export function stopsOf(trip: { stops: string[] }) {
+  return trip.stops;
+}
diff --git a/docs/old-trips.md b/docs/old-trips.md
deleted file mode 100644
index 4444444..0000000
--- a/docs/old-trips.md
+++ /dev/null
@@ -1,2 +0,0 @@
-# Old trips
-Gone.
diff --git a/packages/web/public/trip.png b/packages/web/public/trip.png
new file mode 100644
index 0000000..5555555
Binary files /dev/null and b/packages/web/public/trip.png differ
`;

/** `GET /threads/:id/diff`: build threads answer {@link MOCK_PATCH}; the rest have no build (409). */
export function diffHandlers({
  threads,
  wait,
}: {
  threads: () => readonly ChatListItem[];
  wait: () => Promise<void>;
}) {
  return [
    mockRoute("diff", async ({ params }) => {
      await wait();
      const thread = threads().find((each) => each.id === params.id);
      if (thread === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      if (thread.mode !== "build") {
        return mockError({ status: 409, code: "conflict", message: "The thread has no build" });
      }
      return {
        branch: `canopy/${thread.id}`,
        startSha: "abc1234",
        headSha: "def5678",
        patch: MOCK_PATCH,
      };
    }),
  ];
}
