import { contractRequest } from "@/lib/api/client";
import { apiErrorCode, apiErrorOutputTail } from "@/lib/api/errors";
import type { InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { createInstallsAddMockState, installsAddHandlers } from "../installs-add-mock";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const PROJECT: InstallTarget = { scope: "project", projectId: "p1" };

function start() {
  const state = createInstallsAddMockState({ now: 0 });
  server = setupServer(...installsAddHandlers(state));
  server.listen({ onUnhandledFrame: "error" });
  return state;
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

describe("installsAddHandlers", () => {
  it("previews the three-skill repo with both clash kinds", async () => {
    start();
    const preview = await contractRequest("previewInstall", {
      body: { kind: "skill", source: "acme/agent-skills", target: PROJECT },
    });
    expect(preview.kind === "skill" && preview.items.map((item) => item.clash)).toEqual([
      "target",
      "otherScope",
      "none",
    ]);
  });

  it("fails a broken install with an output tail", async () => {
    start();
    const preview = await contractRequest("previewInstall", {
      body: { kind: "package", source: "npm:pi-broken", target: PROJECT },
    });
    const error = await failure(
      contractRequest("install", { body: { previewId: preview.previewId } }),
    );
    expect(apiErrorCode(error)).toBe("install_failed");
    expect(apiErrorOutputTail(error).length).toBeGreaterThan(0);
  });

  it("refuses a global install without the confirmation", async () => {
    const state = start();
    const preview = await contractRequest("previewInstall", {
      body: { kind: "package", source: "npm:pi-hello", target: { scope: "global" } },
    });
    const error = await failure(
      contractRequest("install", { body: { previewId: preview.previewId } }),
    );
    expect(apiErrorCode(error)).toBe("bad_request");
    const done = await contractRequest("install", {
      body: { previewId: preview.previewId, globalConfirmed: true },
    });
    expect(done.installed).toEqual([
      {
        kind: "package",
        name: "pi-hello",
        scope: "global",
        path: "/Users/sam/.pi/agent/settings.json",
      },
    ]);
    expect(state.installs).toHaveLength(2);
  });

  it("fails the catalog for the query down", async () => {
    start();
    const error = await failure(contractRequest("searchSkillCatalog", { query: { q: "down" } }));
    expect(apiErrorCode(error)).toBe("catalog_unavailable");
  });
});
