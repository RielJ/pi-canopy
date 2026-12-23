import { ShellIdSchema } from "@pi-canopy/shared/shells/shell";
import { describe, expect, it } from "vitest";
import {
  closePane,
  focusedPane,
  MAX_PANES,
  movePane,
  PaneLayoutSchema,
  panesOf,
  resize,
  showBeside,
  showContent,
  sizesOf,
  splitPane,
  toggleZoom,
  type PaneContent,
  type PaneLayout,
} from "../layout";

const thread = (threadId: string, rootId = threadId): PaneContent => ({
  kind: "thread",
  rootId,
  threadId,
});

/** Split and fill, in order: a | b over c | d. */
function layoutOf(...ids: string[]): PaneLayout {
  const [first = "a", ...rest] = ids;
  return rest.reduce(
    (layout, id) => showContent(splitPane(layout), thread(id)),
    showContent(undefined, thread(first)),
  );
}

const shape = (layout: PaneLayout) =>
  layout.rows.map((row) =>
    row.panes.map(({ content }) => (content.kind === "thread" ? content.threadId : content.kind)),
  );
const focus = (layout: PaneLayout) => {
  const content = focusedPane(layout)?.content;
  return content?.kind === "thread" ? content.threadId : content?.kind;
};

describe("showContent", () => {
  it("focuses the pane that has the thread, else replaces the focused pane's", () => {
    const two = layoutOf("a", "b");
    expect(focus(showContent(two, thread("a")))).toBe("a");
    expect(shape(showContent(two, thread("a")))).toEqual([["a", "b"]]);
    expect(shape(showContent(two, thread("c")))).toEqual([["a", "c"]]);
  });

  it("keeps the pane of a thread that moved to another session, and learns the session", () => {
    const moved = showContent(layoutOf("a", "b"), thread("a", "other"));
    expect(shape(moved)).toEqual([["a", "b"]]);
    expect(focusedPane(moved)?.content).toEqual(thread("a", "other"));
  });
});

describe("showBeside", () => {
  const shell: PaneContent = { kind: "shell", shellId: ShellIdSchema.parse("s1") };

  it("gives the shell its own pane, once", () => {
    const two = showBeside(layoutOf("a"), shell);
    expect(shape(two)).toEqual([["a", "shell"]]);
    expect(focus(two)).toBe("shell");
    expect(shape(showBeside(showContent(two, thread("a")), shell))).toEqual([["a", "shell"]]);
    expect(PaneLayoutSchema.parse(two)).toEqual(two);
  });

  it("takes the focused pane when four are open", () => {
    expect(shape(showBeside(layoutOf("a", "b", "c", "d"), shell))).toEqual([
      ["a", "b"],
      ["c", "shell"],
    ]);
  });
});

describe("splitPane", () => {
  it("fills two rows of two and then stops", () => {
    const four = layoutOf("a", "b", "c", "d");
    expect(shape(four)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(panesOf(four)).toHaveLength(MAX_PANES);
    expect(splitPane(four)).toBe(four);
  });

  it("focuses the new session there already is", () => {
    const open = splitPane(layoutOf("a"));
    const back = showContent(open, thread("a"));
    expect(shape(splitPane(back))).toEqual([["a", "new"]]);
    expect(focus(splitPane(back))).toBe("new");
  });

  it("splits the focused pane's own row when it has room", () => {
    const three = layoutOf("a", "b", "c");
    const top = closePane(showContent(three, thread("a")), "pane-2");
    expect(shape(splitPane(top))).toEqual([["a", "new"], ["c"]]);
  });
});

describe("closePane", () => {
  it("focuses the neighbour in the row, then the other row, and drops an empty row", () => {
    const three = layoutOf("a", "b", "c");
    const noC = closePane(three, three.focusedId);
    expect(shape(noC)).toEqual([["a", "b"]]);
    expect(focus(noC)).toBe("a");
    expect(focus(closePane(showContent(three, thread("b")), "pane-2"))).toBe("a");
  });

  it("keeps the last pane, and the focus when another pane closes", () => {
    const one = layoutOf("a");
    expect(closePane(one, "pane-1")).toBe(one);
    expect(focus(closePane(layoutOf("a", "b"), "pane-1"))).toBe("b");
  });

  it("ends the zoom once one pane is left", () => {
    expect(closePane(toggleZoom(layoutOf("a", "b")), "pane-1").isZoomed).toBe(false);
    expect(closePane(toggleZoom(layoutOf("a", "b", "c")), "pane-1").isZoomed).toBe(true);
  });
});

it("moves between panes and stops at the edges", () => {
  const start = showContent(layoutOf("a", "b", "c"), thread("b"));
  expect(focus(movePane(start, "left"))).toBe("a");
  expect(movePane(start, "right")).toBe(start);
  expect(movePane(start, "up")).toBe(start);
  // The row below has one pane: b goes to it.
  expect(focus(movePane(start, "down"))).toBe("c");
});

it("zooms only when something is beside it, and moving away ends it", () => {
  const one = layoutOf("a");
  expect(toggleZoom(one)).toBe(one);
  const zoomed = toggleZoom(layoutOf("a", "b"));
  expect(zoomed.isZoomed).toBe(true);
  expect(movePane(zoomed, "left").isZoomed).toBe(false);
});

it("gives sizes for a row only when every pane has one", () => {
  const sized = resize(layoutOf("a", "b"), { "pane-1": 30, "pane-2": 70 });
  expect(sizesOf(sized, panesOf(sized))).toEqual({ "pane-1": 30, "pane-2": 70 });
  const closed = closePane(sized, "pane-2");
  expect(sizesOf(splitPane(closed), panesOf(splitPane(closed)))).toBeUndefined();
});

it("refuses a saved layout whose focused pane is missing", () => {
  const layout = layoutOf("a", "b");
  expect(PaneLayoutSchema.safeParse(layout).success).toBe(true);
  expect(PaneLayoutSchema.safeParse({ ...layout, focusedId: "gone" }).success).toBe(false);
});
