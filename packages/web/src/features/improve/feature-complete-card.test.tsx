import { renderInProject } from "@/test/project-router";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FeatureCompleteCard } from "./feature-complete-card";

vi.mock("sonner", () => ({ toast: { error: vi.fn<() => void>() } }));

const requests: unknown[] = [];
let release: () => void = () => {};
const server = setupServer(
  http.post("/api/threads/:id/feature-complete", async ({ request, params }) => {
    requests.push({ id: params.id, body: await request.json() });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return HttpResponse.json({ ok: true });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

describe("FeatureCompleteCard", () => {
  it("shows the summary and sends one confirm, disabled while it is pending", async () => {
    renderInProject(
      <FeatureCompleteCard threadId="d-1" summary="Token counts ship in the header." />,
    );
    expect(await screen.findByText("Token counts ship in the header.")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Confirm feature complete" });

    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    await userEvent.click(button);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ id: "d-1", body: { requestId: expect.any(String) } });

    release();
    await waitFor(() => expect(button).toBeEnabled());
    expect(requests).toHaveLength(1);
  });
});
