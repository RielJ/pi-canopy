import * as sdk from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { HostDialogs } from "../host-dialogs";
import { createUiContext } from "../ui-context";

/** Every member of pi's `ExtensionUIContext` (`core/extensions/types.d.ts`). */
const MEMBERS = [
  "select",
  "confirm",
  "input",
  "notify",
  "onTerminalInput",
  "setStatus",
  "setWorkingMessage",
  "setWorkingVisible",
  "setWorkingIndicator",
  "setHiddenThinkingLabel",
  "setWidget",
  "setFooter",
  "setHeader",
  "setTitle",
  "custom",
  "pasteToEditor",
  "setEditorText",
  "getEditorText",
  "editor",
  "addAutocompleteProvider",
  "setEditorComponent",
  "getEditorComponent",
  "theme",
  "getAllThemes",
  "getTheme",
  "setTheme",
  "getToolsExpanded",
  "setToolsExpanded",
];

function context(answer: unknown = undefined) {
  const notes: { method: string; args: unknown[] }[] = [];
  const dialogs = new HostDialogs(() => Promise.resolve({ answer }));
  const ui = createUiContext({
    sdk,
    sessionKey: "s1",
    dialogs,
    holdMs: 60_000,
    notify: (method, args) => notes.push({ method, args }),
  });
  return { ui, notes };
}

describe("createUiContext", () => {
  it("keeps every member through the runner's spread (SP17)", () => {
    const { ui } = context();
    // pi's runner hands each extension `{ ...uiContext }`; a Proxy would lose its methods here.
    const spread = { ...ui };
    expect(Object.keys(spread).toSorted()).toEqual(MEMBERS.toSorted());
    const methods = MEMBERS.filter((member) => member !== "theme");
    expect(
      Object.fromEntries(methods.map((name) => [name, typeof Reflect.get(spread, name)])),
    ).toEqual(Object.fromEntries(methods.map((name) => [name, "function"])));
    expect(spread.theme).toBeInstanceOf(sdk.Theme);
    expect(spread.theme.fg("accent", "x")).toContain("x");
  });

  it("turns answers into each dialog's value and refusals into its refusal value", async () => {
    expect(await context("blue").ui.select("Pick", ["red", "blue"])).toBe("blue");
    expect(await context("green").ui.select("Pick", ["red", "blue"])).toBeUndefined();
    expect(await context(true).ui.confirm("Go?", "Really?")).toBe(true);
    expect(await context(null).ui.confirm("Go?", "Really?")).toBe(false);
    expect(await context("text").ui.input("Name")).toBe("text");
    expect(await context(null).ui.editor("Edit", "draft")).toBeUndefined();
  });

  it("sends status, notices, line widgets and titles, and drops component widgets", () => {
    const { ui, notes } = context();
    ui.notify("hello");
    ui.setStatus("k", "busy");
    ui.setWidget("w", ["line 1", "line 2"]);
    ui.setWidget("c", () => ({ render: () => [], invalidate: () => {} }));
    ui.setTitle("Title");
    expect(notes).toEqual([
      { method: "notify", args: ["hello", "info"] },
      { method: "setStatus", args: ["k", "busy"] },
      { method: "setWidget", args: ["w", ["line 1", "line 2"]] },
      { method: "setTitle", args: ["Title"] },
    ]);
  });
});
