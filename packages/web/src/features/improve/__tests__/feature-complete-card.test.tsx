import { improveThread } from "@/mocks/improve-mock";
import { renderInProject } from "@/test/project-router";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FeatureCompleteCard } from "../feature-complete-card";

vi.mock("sonner", () => ({
  toast: { error: vi.fn<() => void>(), success: vi.fn<() => void>() },
}));

const requests: unknown[] = [];
let release: () => void = () => {};
let failNext = false;
const server = setupServer(
  http.post("/api/threads/:id/feature-complete", async ({ request, params }) => {
    requests.push({ id: params.id, body: await request.json() });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (failNext) {
      return HttpResponse.json(
        { error: { code: "conflict", message: "Nothing to confirm." } },
        { status: 409 },
      );
    }
    return HttpResponse.json({ ok: true });
  }),
  // The lists refetch after the confirm settles; answer with the server's view.
  http.get("/api/threads", () => HttpResponse.json({ threads: [] })),
);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
  failNext = false;
  vi.clearAllMocks();
});
afterAll(() => server.close());

const SUMMARY = "Token counts ship in the header.";
const LIST_KEY = ["threads", { archived: false, rootId: "improve-root", improve: true }] as const;
const FILE_KEY = ["threads", "d-1", "files", "README.md"] as const;

/** A query client whose Improve list holds the driver waiting on the confirm. */
function seededClient() {
  const queryClient = new QueryClient({
    // Keep the seeded data as is: no refetch replaces it before the assertions.
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const driver = improveThread({
    id: "d-1",
    rootId: "improve-root",
    title: "Token counts",
    status: { kind: "needs_you", cause: "ask_user" },
    pendingCompletion: { summary: SUMMARY },
  });
  queryClient.setQueryData(LIST_KEY, { threads: [driver] });
  queryClient.setQueryData(FILE_KEY, { path: "README.md", content: "# hi" });
  return queryClient;
}

function cachedDriver(queryClient: QueryClient): ChatListItem | undefined {
  return queryClient
    .getQueryData<{ threads: ChatListItem[] }>(LIST_KEY)
    ?.threads.find((thread) => thread.id === "d-1");
}

describe("FeatureCompleteCard", () => {
  it("renders the summary's markdown", async () => {
    renderInProject(
      <FeatureCompleteCard threadId="d-1" summary={"- shipped `pair-links`\n- a QR dialog"} />,
    );
    const section = await screen.findByRole("region", { name: "Feature ready to confirm" });
    expect(section.querySelectorAll("ul > li")).toHaveLength(2);
    expect(section.querySelector("code")).toHaveTextContent("pair-links");
  });

  it("shows the summary and sends one confirm, disabled while it is pending", async () => {
    renderInProject(<FeatureCompleteCard threadId="d-1" summary={SUMMARY} />);
    const section = await screen.findByRole("region", { name: "Feature ready to confirm" });
    expect(within(section).getByText(SUMMARY)).toBeInTheDocument();
    const button = within(section).getByRole("button", { name: "Confirm feature complete" });

    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    await userEvent.click(button);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ id: "d-1", body: { requestId: expect.any(String) } });

    release();
    await waitFor(() => expect(button).toBeEnabled());
    expect(requests).toHaveLength(1);
  });

  it("marks the row Done at once and toasts when the server agrees (F46)", async () => {
    const queryClient = seededClient();
    renderInProject(<FeatureCompleteCard threadId="d-1" summary={SUMMARY} />, { queryClient });
    await userEvent.click(await screen.findByRole("button", { name: "Confirm feature complete" }));

    // Before the server answers, the cached row already reads Done with no pending card.
    await waitFor(() => expect(cachedDriver(queryClient)?.status).toEqual({ kind: "done" }));
    expect(cachedDriver(queryClient)?.pendingCompletion).toBeUndefined();
    expect(queryClient.getQueryData(FILE_KEY)).toEqual({ path: "README.md", content: "# hi" });
    expect(toast.success).not.toHaveBeenCalled();

    release();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Feature marked complete"));
  });

  it("puts the row back and shows the error when the confirm fails", async () => {
    failNext = true;
    const queryClient = seededClient();
    renderInProject(<FeatureCompleteCard threadId="d-1" summary={SUMMARY} />, { queryClient });
    await userEvent.click(await screen.findByRole("button", { name: "Confirm feature complete" }));
    await waitFor(() => expect(cachedDriver(queryClient)?.status).toEqual({ kind: "done" }));

    release();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't confirm the feature", expect.anything()),
    );
    expect(cachedDriver(queryClient)).toMatchObject({
      status: { kind: "needs_you", cause: "ask_user" },
      pendingCompletion: { summary: SUMMARY },
    });
    expect(toast.success).not.toHaveBeenCalled();
  });
});
