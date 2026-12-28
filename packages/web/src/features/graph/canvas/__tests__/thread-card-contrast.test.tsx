/**
 * Thread-structure AC-A11 (FR-G11): every text colour a card uses meets WCAG AA (4.5:1) against
 * the card, in the light and the dark theme. The test renders cards in every state, collects the
 * `text-*` colour classes they carry, and computes each token's contrast from `index.css`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { render } from "@testing-library/react";
import { wcagContrast } from "culori";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import type { Emphasis } from "../graph-context";
import { ThreadCard } from "../thread-card";

/** The `--name: value;` custom properties declared directly in one top-level block. */
function themeTokens(selector: string): ReadonlyMap<string, string> {
  // index.css may split one selector over several blocks (the app header height has its own
  // `:root` block), so read every block that opens with exactly this selector.
  const tokens = new Map<string, string>();
  let start = CSS.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`no ${selector} block in index.css`);
  while (start !== -1) {
    const body = CSS.slice(start, CSS.indexOf("\n}", start));
    for (const { groups } of body.matchAll(/--(?<name>[\w-]+):\s*(?<value>[^;]+);/g)) {
      if (groups?.name !== undefined && groups.value !== undefined) {
        tokens.set(groups.name, groups.value.trim());
      }
    }
    start = CSS.indexOf(`\n${selector} {`, start + 1);
  }
  return tokens;
}

/** `text-*` utilities that set size, alignment or wrapping, not colour. */
const NOT_COLOUR = new Set([
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "left",
  "start",
  "center",
  "right",
  "end",
  "wrap",
  "nowrap",
  "balance",
  "pretty",
  "ellipsis",
  "clip",
]);

const STATUSES: readonly ThreadStatus[] = [
  { kind: "idle" },
  { kind: "ready" },
  { kind: "building" },
  { kind: "discussing" },
  { kind: "queued", position: 2 },
  { kind: "failed", reason: "boom" },
  { kind: "waiting", settled: 1, total: 3 },
  { kind: "waiting_on_sibling" },
  { kind: "behind_dep" },
  { kind: "needs_you", cause: "ask_user" },
  { kind: "done" },
  { kind: "completing" },
];

// `join`, not `new URL`: under jsdom the global URL is jsdom's, which `fs` does not accept.
const CSS = readFileSync(join(import.meta.dirname, "../../../../app/index.css"), "utf8");

// The app's own type sizes (`--text-small: …` under `@theme`): `text-small` is a size, not a colour.
for (const { groups } of CSS.matchAll(/--text-(?<name>\w+):/g)) {
  if (groups?.name !== undefined) NOT_COLOUR.add(groups.name);
}

const EMPHASES: readonly Emphasis[] = ["normal", "lit", "dim"];

/** Every colour class on every element of cards in every status and emphasis. */
function colourClasses(): Set<string> {
  const found = new Set<string>();
  for (const status of STATUSES) {
    for (const emphasis of EMPHASES) {
      const { container, unmount } = render(
        <ThreadCard
          node={graphNode("n", { status, goal: "A goal.", unblocks: 2, taskId: "t" })}
          task={{ kind: "bug", unblocks: 0, others: 0 }}
          waitingOn="Parser"
          needsYou={1}
          emphasis={emphasis}
          tabbable
          onOpen={() => {}}
          onKeyDown={() => {}}
          onHighlight={() => {}}
        />,
      );
      for (const element of [container, ...container.querySelectorAll("*")]) {
        for (const name of element.classList) {
          // Only the base state: `hover:`/`focus:` variants never colour text on the card.
          const token = /^text-(?!\[)(?<token>.+)$/.exec(name)?.groups?.token;
          if (token !== undefined && !NOT_COLOUR.has(token)) found.add(token);
        }
        expect(element.getAttribute("class") ?? "").not.toMatch(/(^|\s)opacity-/);
      }
      unmount();
    }
  }
  return found;
}

describe("ThreadCard text contrast (AC-A11)", () => {
  const tokens = colourClasses();

  it("uses opaque theme tokens only", () => {
    expect(tokens.size).toBeGreaterThan(0);
    for (const token of tokens) expect(token, `text-${token}`).not.toContain("/");
  });

  for (const selector of [":root", ".dark"]) {
    it(`meets 4.5:1 against the card in ${selector}`, () => {
      const theme = themeTokens(selector);
      const card = theme.get("card");
      expect(card).toBeDefined();
      const failures = [...tokens].flatMap((token) => {
        const colour = theme.get(token);
        if (colour === undefined) return [`text-${token}: no --${token} in ${selector}`];
        const ratio = wcagContrast(colour, card ?? "");
        return ratio >= 4.5 ? [] : [`text-${token}: ${ratio.toFixed(2)}:1`];
      });
      expect(failures).toEqual([]);
    });
  }
});
