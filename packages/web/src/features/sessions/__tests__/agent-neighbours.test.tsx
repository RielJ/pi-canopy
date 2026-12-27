import { render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentNeighbours } from "../agent-neighbours";

const list = vi.hoisted(() => ({
  current: { data: undefined as [] | undefined, isPending: true },
}));
vi.mock("@/features/chat-list/queries", () => ({ useChatRows: () => list.current }));
vi.mock("@/features/sync/sync-provider", () => ({
  useSyncClient: () => ({ warm: () => Promise.resolve() }),
}));

beforeEach(() => {
  list.current = { data: undefined, isPending: true };
});

it("takes the row's height on an agent's page while the list loads", () => {
  const { container, rerender } = render(<AgentNeighbours threadId="agent" rootId="head" />);
  expect(container.firstElementChild).toHaveClass("h-11");

  list.current = { data: [], isPending: false };
  rerender(<AgentNeighbours threadId="agent" rootId="head" />);
  expect(container).toBeEmptyDOMElement();
});

it("takes no height on a session's page, which may have no agents", () => {
  const { container } = render(<AgentNeighbours threadId="head" rootId="head" />);
  expect(container).toBeEmptyDOMElement();
});
