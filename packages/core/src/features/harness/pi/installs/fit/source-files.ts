/**
 * The source files of one extension: its entry files and every local file they import, parsed.
 * Files are read as text and never run (sessions spec EX-7).
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parse } from "@babel/parser";
import * as t from "@babel/types";

const MAX_FILES = 400;
const MAX_BYTES = 1_000_000;
const SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.js"];

export type SourceFile = {
  readonly path: string;
  readonly ast: t.File;
  /** Absolute path of each local module it imports, by specifier. */
  readonly imports: ReadonlyMap<string, string>;
};

export type ExtensionSources = {
  readonly files: ReadonlyMap<string, SourceFile>;
  /** False when a file was missing, too big or unparseable: what it does is then unknown. */
  readonly complete: boolean;
};

function parseSource(text: string): t.File | undefined {
  try {
    return parse(text, { sourceType: "unambiguous", plugins: ["typescript", "jsx"] });
  } catch {
    try {
      // `<T>value` casts and generic arrows clash with JSX.
      return parse(text, { sourceType: "unambiguous", plugins: ["typescript"] });
    } catch {
      return undefined;
    }
  }
}

/** Every module the file loads at run time; type-only imports are gone by then. */
export function specifiers(ast: t.File): string[] {
  const found: string[] = [];
  t.traverseFast(ast, (node) => {
    if (t.isImportDeclaration(node)) {
      if (node.importKind !== "type") found.push(node.source.value);
    } else if (t.isExportNamedDeclaration(node) || t.isExportAllDeclaration(node)) {
      if (node.source && node.exportKind !== "type") found.push(node.source.value);
    } else if (t.isImportExpression(node)) {
      if (t.isStringLiteral(node.source)) found.push(node.source.value);
    } else if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: "require" })) {
      const [first] = node.arguments;
      if (t.isStringLiteral(first)) found.push(first.value);
    }
  });
  return found;
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isFile() && found.size <= MAX_BYTES,
    () => false,
  );
}

async function resolveLocal(from: string, specifier: string): Promise<string | undefined> {
  const base = resolve(dirname(from), specifier);
  // TypeScript sources may name the compiled file: `./tool.js` is `./tool.ts` on disk.
  const bases = [base, base.replace(/\.(m?)js$/, ".$1ts")];
  for (const candidate of bases.flatMap((path) => SUFFIXES.map((suffix) => path + suffix))) {
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

/** Reads `entries` and the local files they import, up to {@link MAX_FILES}. */
export async function readSources(entries: readonly string[]): Promise<ExtensionSources> {
  const files = new Map<string, SourceFile>();
  const queue = [...entries];
  const seen = new Set(queue);
  let complete = entries.length > 0;
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (files.size >= MAX_FILES) return { files, complete: false };
    const text = (await isFile(path)) ? await readFile(path, "utf8") : undefined;
    const ast = text === undefined ? undefined : parseSource(text);
    if (ast === undefined) {
      complete = false;
      continue;
    }
    const imports = new Map<string, string>();
    for (const specifier of specifiers(ast)) {
      if (!specifier.startsWith(".") || specifier.endsWith(".json")) continue;
      const target = await resolveLocal(path, specifier);
      if (target === undefined) {
        complete = false;
        continue;
      }
      imports.set(specifier, target);
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
    files.set(path, { path, ast, imports });
  }
  return { files, complete };
}
