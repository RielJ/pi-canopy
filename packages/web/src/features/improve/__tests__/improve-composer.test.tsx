import { createMockApi } from "@/mocks/handlers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImproveComposer } from "../improve-composer";

vi.mock("react-textarea-autosize", () => ({
  default: ({ minRows: _min, maxRows: _max, ...props }: Record<string, unknown>) => (
    <textarea {...props} />
  ),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => Promise.resolve() }));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderComposer() {
  const mock = createMockApi({ signedIn: true });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ImproveComposer projectId="p-ship" />
    </QueryClientProvider>,
  );
  return { textbox: screen.getByRole("textbox", { name: "Change description" }) };
}

describe("the Improve composer's / skill picker (FR-S6)", () => {
  it("lists the project's skills on / and inserts /skill:name with Enter, without starting", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/td");
    const list = await screen.findByRole("listbox", { name: "Skills" });
    expect(within(list).getAllByRole("option")[0]).toHaveTextContent("tdd");
    await user.keyboard("{Enter}");
    expect(textbox).toHaveValue("/skill:tdd ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("opens on /skil, before the colon is typed", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/skil");
    const list = await screen.findByRole("listbox", { name: "Skills" });
    await waitFor(() => expect(within(list).getAllByRole("option").length).toBeGreaterThan(1));
  });
});
