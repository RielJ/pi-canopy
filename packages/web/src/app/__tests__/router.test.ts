import { createMemoryHistory } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { createAppRouter } from "../router";

/** The search the graph route hands to its component, for a URL typed into the address bar. */
function graphSearch(url: string) {
  const router = createAppRouter({
    queryClient: new QueryClient(),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const matches = router.matchRoutes(router.parseLocation(router.history.location));
  return matches.at(-1)?.search;
}

describe("graph route search", () => {
  it("keeps valid params", () => {
    expect(graphSearch("/p/p1/r/r1?q=sync&status=%5B%22running%22%5D&view=list")).toMatchObject({
      q: "sync",
      status: ["running"],
      view: "list",
    });
  });

  it("reads one bare status or mode as a list of one", () => {
    expect(graphSearch("/p/p1?status=running&mode=build")).toMatchObject({
      status: ["running"],
      mode: ["build"],
    });
  });

  // The router spreads the validator's result over the raw params, so a param the validator
  // leaves out would reach the graph unvalidated.
  it("drops bad params instead of passing the raw value through", () => {
    const search = graphSearch("/p/p1?status=bogus&mode=7&view=grid&hideSettled=yes&focus=");
    expect(search?.status).toBeUndefined();
    expect(search?.mode).toBeUndefined();
    expect(search?.view).toBeUndefined();
    expect(search?.hideSettled).toBeUndefined();
    expect(search?.focus).toBeUndefined();
  });
});
