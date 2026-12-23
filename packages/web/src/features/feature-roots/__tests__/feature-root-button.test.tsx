import { sampleData } from "@/mocks/fixtures";
import { SyncProvider } from "@/features/sync/sync-provider";
import { MOCK_FEATURE_ROOT_IDS, seedFeatureRoots } from "@/mocks/feature-roots-mock";
import { createMockApi } from "@/mocks/handlers";
import { renderInProject } from "@/test/project-router";
import type { TreeSummary } from "@pi-canopy/shared/tree/tree";
import { treeSummaryOf } from "@/mocks/tree-summary";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureRootButton } from "../feature-root-button";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function rootsFor() {
  const now = Date.now();
  const data = sampleData(now);
  seedFeatureRoots(data, now);
  const mock = createMockApi({ signedIn: true, ...data });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  return (id: string): TreeSummary => treeSummaryOf(data.roots.find((root) => root.id === id)!);
}

describe("FeatureRootButton", () => {
  it("renders nothing for a root that is not a feature root", async () => {
    const root = rootsFor();
    renderInProject(
      <div data-testid="slot">
        <FeatureRootButton root={root("root-canopy")} />
      </div>,
    );
    expect(await screen.findByTestId("slot")).toBeEmptyDOMElement();
  });

  it("shows the merge state and opens the feature root bar", async () => {
    const root = rootsFor();
    renderInProject(
      <SyncProvider>
        <FeatureRootButton root={root(MOCK_FEATURE_ROOT_IDS.conflict)} />
      </SyncProvider>,
    );
    const button = await screen.findByRole("button", { name: "Feature branch: Merge conflict" });
    await userEvent.click(button);
    const panel = within(await screen.findByRole("dialog", { name: "Feature branch" }));
    expect(panel.getByText("canopy/feat-search")).toBeInTheDocument();
    expect(panel.getByRole("button", { name: "Merge again" })).toBeEnabled();
  });
});
