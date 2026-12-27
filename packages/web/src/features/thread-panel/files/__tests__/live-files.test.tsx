import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiffView } from "../diff-view";
import { FilesPanel } from "../files-panel";

const patchOf = (...names: string[]) =>
  names
    .map(
      (name) =>
        `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+text of ${name}\n`,
    )
    .join("");

let patch = "";
const asked = vi.fn<() => Promise<Response>>(() => Promise.resolve(Response.json({ patch })));

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockClear();
  vi.stubGlobal("fetch", asked);
  patch = patchOf("one.ts");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function show(ui: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

it("lists a file written while the Files tab is open, without a message or a turn", async () => {
  const { unmount } = show(<FilesPanel threadId="a" activityAt={1} />);
  await wait(10);
  expect(screen.getByText("1 file changed")).toBeInTheDocument();
  patch = patchOf("one.ts", "two.ts");
  await wait(5_100);
  expect(screen.getByText("2 files changed")).toBeInTheDocument();

  unmount();
  asked.mockClear();
  await wait(20_000);
  expect(asked).not.toHaveBeenCalled();
});

it("follows the file in an open diff", async () => {
  show(
    <DiffView
      threadId="a"
      path="one.ts"
      activityAt={1}
      nodeTitle={undefined}
      onClose={() => undefined}
    />,
  );
  await wait(10);
  expect(screen.getAllByTestId("diff-line")).toHaveLength(1);
  patch = patch.replace("+1 @@", "+1,2 @@") + "+more\n";
  await wait(5_100);
  expect(screen.getAllByTestId("diff-line")).toHaveLength(2);
});
