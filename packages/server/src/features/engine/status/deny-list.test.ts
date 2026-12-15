import { NODE_DENY_LIST, TERMINAL_DENY_LIST } from "@pi-canopy/host/protocol/deny-defaults";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { defaultDenyList, DenyListStore } from "./deny-list";

let store: Store;
let lists: DenyListStore;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  lists = new DenyListStore({ store, now: () => 1 });
});

afterEach(() => store.close());

describe("DenyListStore", () => {
  it("shows canopy's defaults for a class the user never edited", () => {
    expect(lists.all()).toEqual({
      interactive: defaultDenyList("interactive"),
      tree: defaultDenyList("tree"),
    });
    expect(lists.get("tree")).toHaveLength(NODE_DENY_LIST.length);
    expect(lists.get("tree").every((entry) => entry.origin === "default")).toBe(true);
    expect(lists.forHost("interactive")).toEqual(TERMINAL_DENY_LIST);
  });

  it("keeps a saved list per class, as the host gets it", () => {
    const [first] = defaultDenyList("tree");
    if (first === undefined) throw new Error("no default tree entry");
    lists.set("tree", [first, { extension: "my-ext", reason: "too noisy", origin: "user" }]);

    expect(lists.get("tree")).toEqual([
      first,
      { extension: "my-ext", reason: "too noisy", origin: "user" },
    ]);
    expect(lists.forHost("tree")).toEqual([
      { name: first.extension, reason: first.reason },
      { name: "my-ext", reason: "too noisy" },
    ]);
    // The other class still follows the defaults.
    expect(lists.get("interactive")).toEqual(defaultDenyList("interactive"));

    // An empty list is a choice too: it does not fall back to the defaults.
    lists.set("tree", []);
    expect(lists.get("tree")).toEqual([]);
    expect(new DenyListStore({ store }).get("tree")).toEqual([]);
  });

  it("refuses an extension listed twice", () => {
    const entry = { extension: "x", reason: "r", origin: "user" } as const;
    expect(() => lists.set("interactive", [entry, entry])).toThrow(/listed twice/);
    expect(lists.get("interactive")).toEqual(defaultDenyList("interactive"));
  });
});
