/**
 * The names of the tools an extension registers, read from its source. A name built while the
 * extension runs cannot be read, and the result says so.
 */
import * as t from "@babel/types";
import type { ExtensionSources, SourceFile } from "./source-files";

const MAX_DEPTH = 6;

type Binding =
  | { readonly kind: "value"; readonly node: t.Node }
  | { readonly kind: "import"; readonly from: string; readonly name: string };

/** What each name in a file stands for. A name declared twice is left out. */
function bindingsOf(file: SourceFile): ReadonlyMap<string, Binding> {
  const found = new Map<string, Binding>();
  const twice = new Set<string>();
  const add = (name: string, binding: Binding): void => {
    if (found.has(name)) twice.add(name);
    found.set(name, binding);
  };
  t.traverseFast(file.ast, (node) => {
    if (t.isVariableDeclarator(node)) {
      if (t.isIdentifier(node.id) && node.init) {
        add(node.id.name, { kind: "value", node: node.init });
      }
    } else if (t.isFunctionDeclaration(node)) {
      if (node.id) add(node.id.name, { kind: "value", node });
    } else if (t.isImportDeclaration(node)) {
      const from = file.imports.get(node.source.value);
      if (from === undefined) return;
      for (const specifier of node.specifiers) {
        if (!t.isImportSpecifier(specifier)) continue;
        const { imported, local } = specifier;
        const name = t.isIdentifier(imported) ? imported.name : imported.value;
        add(local.name, { kind: "import", from, name });
      }
    }
  });
  for (const name of twice) found.delete(name);
  return found;
}

/** The one value a function returns, or undefined when it has several or none. */
function returnedBy(node: t.Node): t.Node | undefined {
  if (!t.isFunction(node)) return undefined;
  if (!t.isBlockStatement(node.body)) return node.body;
  const returns = node.body.body.filter((statement) => t.isReturnStatement(statement));
  return returns.length === 1 ? (returns[0]?.argument ?? undefined) : undefined;
}

export type ToolNames = { readonly names: readonly string[]; readonly complete: boolean };

export function registeredTools({ files }: ExtensionSources): ToolNames {
  const cache = new Map<string, ReadonlyMap<string, Binding>>();
  const bindings = (path: string): ReadonlyMap<string, Binding> | undefined => {
    const known = cache.get(path);
    if (known !== undefined) return known;
    const file = files.get(path);
    if (file === undefined) return undefined;
    const read = bindingsOf(file);
    cache.set(path, read);
    return read;
  };

  type Found = { readonly node: t.Node; readonly path: string };

  /** Follows names, casts and helper calls to the value itself. */
  function valueOf({ node, path }: Found, depth = 0): Found | undefined {
    if (depth > MAX_DEPTH) return undefined;
    if (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node)) {
      return valueOf({ node: node.expression, path }, depth + 1);
    }
    if (t.isIdentifier(node)) {
      const binding = bindings(path)?.get(node.name);
      if (binding === undefined) return undefined;
      if (binding.kind === "value") return valueOf({ node: binding.node, path }, depth + 1);
      return valueOf({ node: t.identifier(binding.name), path: binding.from }, depth + 1);
    }
    if (t.isCallExpression(node)) {
      const callee = t.isIdentifier(node.callee)
        ? valueOf({ node: node.callee, path }, depth + 1)
        : undefined;
      const returned = callee === undefined ? undefined : returnedBy(callee.node);
      if (callee !== undefined && returned !== undefined) {
        return valueOf({ node: returned, path: callee.path }, depth + 1);
      }
      // pi's `defineTool({ … })` returns its argument.
      const [first] = node.arguments;
      return t.isIdentifier(node.callee, { name: "defineTool" }) && first !== undefined
        ? valueOf({ node: first, path }, depth + 1)
        : undefined;
    }
    return { node, path };
  }

  function nameOf(tool: Found): string | undefined {
    const value = valueOf(tool);
    if (value === undefined || !t.isObjectExpression(value.node)) return undefined;
    for (const property of value.node.properties) {
      if (!t.isObjectProperty(property) || property.computed) continue;
      const isName =
        t.isIdentifier(property.key, { name: "name" }) ||
        t.isStringLiteral(property.key, { value: "name" });
      if (!isName) continue;
      const name = valueOf({ node: property.value, path: value.path })?.node;
      if (t.isStringLiteral(name)) return name.value;
      if (t.isTemplateLiteral(name) && name.expressions.length === 0) {
        return name.quasis[0]?.value.cooked ?? undefined;
      }
      return undefined;
    }
    return undefined;
  }

  const names = new Set<string>();
  let complete = true;
  for (const { path, ast } of files.values()) {
    t.traverseFast(ast, (node) => {
      if (!t.isCallExpression(node) && !t.isOptionalCallExpression(node)) return;
      if (!t.isMemberExpression(node.callee) && !t.isOptionalMemberExpression(node.callee)) return;
      if (!t.isIdentifier(node.callee.property, { name: "registerTool" })) return;
      const [tool] = node.arguments;
      const name = tool === undefined ? undefined : nameOf({ node: tool, path });
      if (name === undefined) complete = false;
      else names.add(name);
    });
  }
  return { names: [...names].toSorted(), complete };
}
