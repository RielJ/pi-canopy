import type { HighlightResult } from "streamdown";
import type {
  Node,
  Parser as ParserType,
  QueryMatch,
  QueryPredicate,
  Query as QueryType,
} from "web-tree-sitter";
import { GRAMMARS, type Grammar, type TreeSitterLanguage } from "./grammars";
import { paint, type Capture } from "./paint";

/** Past this many characters a block stays plain: painting is linear, but parsing a huge paste
 *  on the main thread is not worth a frozen frame. */
export const MAX_HIGHLIGHT_LENGTH = 1_000_000;

export interface TreeSitterDeps {
  /** Starts the tree-sitter runtime (its own `.wasm`) and returns the module. */
  readonly init: () => Promise<typeof import("web-tree-sitter")>;
  readonly grammars: Readonly<Record<TreeSitterLanguage, Grammar>>;
}

export interface TreeSitterHighlighter {
  /** Tokens now when `language` has loaded, else null (and `ready` loads it). */
  highlightNow(code: string, language: TreeSitterLanguage): HighlightResult | null;
  /** Loads the runtime and `language`'s grammar and queries, once. */
  ready(language: TreeSitterLanguage): Promise<void>;
}

interface Loaded {
  readonly parser: ParserType;
  readonly query: QueryType;
}

export function createTreeSitterHighlighter(deps: TreeSitterDeps): TreeSitterHighlighter {
  let runtime: Promise<typeof import("web-tree-sitter")> | undefined;
  const loaded = new Map<TreeSitterLanguage, Loaded>();
  const loading = new Map<TreeSitterLanguage, Promise<void>>();

  const load = async (language: TreeSitterLanguage): Promise<void> => {
    runtime ??= deps.init();
    const { Parser, Language, Query } = await runtime;
    const grammar = deps.grammars[language];
    const [wasm, queries] = await Promise.all([grammar.wasm(), grammar.queries()]);
    const lang = await Language.load(wasm);
    const parser = new Parser();
    parser.setLanguage(lang);
    loaded.set(language, { parser, query: new Query(lang, queries.join("\n")) });
  };

  return {
    ready(language) {
      let pending = loading.get(language);
      if (pending === undefined) {
        pending = load(language);
        // A failed load is retried on the next call rather than cached as a failure forever.
        pending.catch(() => loading.delete(language));
        loading.set(language, pending);
      }
      return pending;
    },
    highlightNow(code, language) {
      const ready = loaded.get(language);
      if (ready === undefined) return null;
      if (code.length > MAX_HIGHLIGHT_LENGTH) return paint(code, []);
      const tree = ready.parser.parse(code);
      if (tree === null) return paint(code, []);
      try {
        const captures: Capture[] = [];
        for (const match of ready.query.matches(tree.rootNode)) {
          if (!passes(match, ready.query.predicates[match.patternIndex] ?? [])) continue;
          const priority = Number(match.setProperties?.priority ?? Number.NaN);
          for (const capture of match.captures) {
            captures.push({
              name: capture.name,
              start: capture.node.startIndex,
              end: capture.node.endIndex,
              patternIndex: match.patternIndex,
              ...(Number.isFinite(priority) && { priority }),
            });
          }
        }
        return paint(code, captures, language);
      } finally {
        // Trees live in wasm memory; the garbage collector never frees them.
        tree.delete();
      }
    },
  };
}

/**
 * Neovim's own predicates, which web-tree-sitter leaves to the caller (it applies `match?`, `eq?`,
 * `any-of?` and their `not-` forms itself). An operator not listed here passes.
 */
function passes(match: QueryMatch, predicates: readonly QueryPredicate[]): boolean {
  return predicates.every(({ operator, operands }) => {
    const negated = operator.startsWith("not-");
    const name = negated ? operator.slice(4) : operator;
    const [first, ...rest] = operands;
    const node = first?.type === "capture" ? capturedNode(match, first.name) : undefined;
    if (node === undefined) return true;
    const values = rest.flatMap((operand) => (operand.type === "string" ? [operand.value] : []));
    const result = NEOVIM_PREDICATES[name]?.(node, values);
    return result === undefined ? true : result !== negated;
  });
}

function capturedNode(match: QueryMatch, name: string): Node | undefined {
  return match.captures.find((capture) => capture.name === name)?.node;
}

const NEOVIM_PREDICATES: Readonly<
  Record<string, (node: Node, values: readonly string[]) => boolean>
> = {
  "contains?": (node, values) => values.some((value) => node.text.includes(value)),
  "has-parent?": (node, types) => types.includes(node.parent?.type ?? ""),
  "has-ancestor?": (node, types) => {
    for (let parent = node.parent; parent !== null; parent = parent.parent) {
      if (types.includes(parent.type)) return true;
    }
    return false;
  },
  "kind-eq?": (node, types) => types.includes(node.type),
};

/** The app's highlighter: the runtime and every grammar load lazily, from their own chunks. */
export const treeSitter: TreeSitterHighlighter = createTreeSitterHighlighter({
  init: async () => {
    const [module, runtimeUrl] = await Promise.all([
      import("web-tree-sitter"),
      import("web-tree-sitter/web-tree-sitter.wasm?url").then((loaded) => loaded.default),
    ]);
    await module.Parser.init({ locateFile: () => runtimeUrl });
    return module;
  },
  grammars: GRAMMARS,
});
