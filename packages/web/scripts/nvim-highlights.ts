/**
 * Regenerates the code colours from the local Neovim, so chat code reads as it does in the editor.
 *
 *   node packages/web/scripts/nvim-highlights.ts
 *
 * Writes into `src/lib/code-highlight/tree-sitter/nvim/`:
 * - `<language>.scm`: the highlight query files Neovim itself loads for the language (asked with
 *   `vim.treesitter.query.get_files`, so `; inherits:` parents, `; extends` overrides and the
 *   user's data dir resolve as in the editor), joined in Neovim's order, `#lua-match?` rewritten to
 *   `#match?` with a JavaScript regex, and
 *   every pattern the npm grammar rejects dropped (Neovim pins newer grammar revisions; each drop is
 *   printed).
 * - `theme.json`: the colour of every `@capture` highlight group and `Normal`, read from a headless
 *   Neovim with the user's config, so the colourscheme and its overrides come through exactly.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, Parser, Query } from "web-tree-sitter";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(web, "src/lib/code-highlight/tree-sitter/nvim");

/** The query set per language and the npm grammar it has to compile against. */
const LANGUAGES: ReadonlyArray<readonly [language: string, wasm: string]> = [
  ["typescript", "tree-sitter-typescript/tree-sitter-typescript.wasm"],
  ["tsx", "tree-sitter-typescript/tree-sitter-tsx.wasm"],
  ["javascript", "tree-sitter-javascript/tree-sitter-javascript.wasm"],
  ["python", "tree-sitter-python/tree-sitter-python.wasm"],
  ["go", "tree-sitter-go/tree-sitter-go.wasm"],
  ["rust", "tree-sitter-rust/tree-sitter-rust.wasm"],
  ["bash", "tree-sitter-bash/tree-sitter-bash.wasm"],
  ["json", "tree-sitter-json/tree-sitter-json.wasm"],
  ["css", "tree-sitter-css/tree-sitter-css.wasm"],
];

/** Runs Lua in a headless Neovim with the user's config and returns what it writes to `file`. */
function neovimLua(lua: string, file: string): string {
  execFileSync("nvim", ["--headless", "-c", `lua ${lua.replace(/\n\s*/g, " ")}`, "-c", "qa!"]);
  return readFileSync(file, "utf8");
}

/** Every highlight query file Neovim loads per language, in the order it loads them. */
function neovimQueryFiles(): Record<string, string[]> {
  const dump = join(out, "files.json");
  const names = LANGUAGES.map(([name]) => `"${name}"`).join(", ");
  const lua = `
    local files = {}
    for _, lang in ipairs({ ${names} }) do
      files[lang] = vim.treesitter.query.get_files(lang, "highlights")
    end
    vim.fn.writefile({ vim.json.encode(files) }, "${dump}")
  `;
  const files = JSON.parse(neovimLua(lua, dump)) as Record<string, string[]>;
  rmSync(dump);
  return files;
}

/** Lua character classes as the body of a JavaScript character class. */
const LUA_CLASSES: Readonly<Record<string, string>> = {
  a: "A-Za-z",
  c: "\\x00-\\x1f",
  d: "0-9",
  l: "a-z",
  p: "!-/:-@\\[-`{-~",
  s: " \\t\\n\\r\\f\\v",
  u: "A-Z",
  w: "A-Za-z0-9",
  x: "0-9A-Fa-f",
};

/** A Lua pattern (`^%u[%w_]*$`) as the equivalent JavaScript regex source. */
export function luaPatternToRegex(pattern: string): string {
  let regex = "";
  let inSet = false;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern.charAt(index);
    if (char === "%") {
      const next = pattern.charAt(++index);
      const lower = next.toLowerCase();
      const body = LUA_CLASSES[lower];
      if (body === undefined) regex += `\\${next}`;
      else if (inSet)
        regex += body; // A negated class inside a set does not occur in the queries.
      else regex += next === lower ? `[${body}]` : `[^${body}]`;
    } else if (inSet) {
      if (char === "]") inSet = false;
      regex += char === "\\" ? "\\\\" : char;
    } else if (char === "[") {
      inSet = true;
      regex += char;
      // `[]` and `[^]` open with a literal bracket in Lua.
      if (pattern.charAt(index + 1) === "^") regex += pattern.charAt(++index);
      if (pattern.charAt(index + 1) === "]") regex += `\\${pattern.charAt(++index)}`;
    } else if (char === "-") regex += "*?";
    else if (char === ".") regex += "[\\s\\S]";
    else if ("\\/{}|".includes(char)) regex += `\\${char}`;
    else regex += char;
  }
  return regex;
}

/** `(#lua-match? @x "pat")` as `(#match? @x "regex")`, escaped for a query string. */
function rewriteLuaMatch(source: string): string {
  return source.replace(
    /#(not-)?lua-match\?(\s+@[\w.]+\s+)"((?:[^"\\]|\\.)*)"/g,
    (_, not: string | undefined, capture: string, pattern: string) => {
      const regex = luaPatternToRegex(pattern.replace(/\\(.)/g, "$1"));
      const escaped = regex.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return `#${not ?? ""}match?${capture}"${escaped}"`;
    },
  );
}

/** Top-level patterns, each with the comments that precede it. */
export function splitPatterns(source: string): string[] {
  const patterns: string[] = [];
  let current = "";
  let depth = 0;
  let closed = false;
  for (let index = 0; index < source.length; index++) {
    const char = source.charAt(index);
    if (char === ";") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      current += source.slice(index, stop);
      index = stop - 1;
      continue;
    }
    if (depth === 0 && closed && (char === "(" || char === "[" || char === '"')) {
      patterns.push(current);
      current = "";
      closed = false;
    }
    if (char === '"') {
      let end = index + 1;
      while (end < source.length && source.charAt(end) !== '"')
        end += source.charAt(end) === "\\" ? 2 : 1;
      current += source.slice(index, end + 1);
      index = end;
      if (depth === 0) closed = true;
      continue;
    }
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") {
      depth--;
      if (depth === 0) closed = true;
    }
    current += char;
  }
  if (current.trim()) patterns.push(current);
  return patterns;
}

/**
 * A pattern that compiles, or null. A `["try" "except*" …] @keyword` list whose grammar lacks
 * some of its tokens keeps the ones it has, so one newer keyword doesn't uncolour the rest.
 */
function keep(language: Language, pattern: string): string | null {
  if (compiles(language, pattern)) return pattern;
  const list = /^(\s*(?:;[^\n]*\n\s*)*)\[((?:\s|"(?:[^"\\]|\\.)*")*)\]([^]*)$/.exec(pattern);
  if (list === null) return null;
  const [, comments = "", body = "", rest = ""] = list;
  const tokens = [...body.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((match) => match[0]);
  const good = tokens.filter((token) => compiles(language, `${token} @x`));
  if (good.length === 0) return null;
  const rebuilt = `${comments}[\n  ${good.join("\n  ")}\n]${rest}`;
  return compiles(language, rebuilt) ? rebuilt : null;
}

function compiles(language: Language, source: string): boolean {
  try {
    new Query(language, source).delete();
    return true;
  } catch {
    return false;
  }
}

async function writeQueries(): Promise<void> {
  await Parser.init();
  const files = neovimQueryFiles();
  for (const [name, wasm] of LANGUAGES) {
    const language = await Language.load(readFileSync(join(web, "node_modules", wasm)));
    const paths = files[name] ?? [];
    if (paths.length === 0) {
      process.stdout.write(
        `${name}: Neovim has no highlights query; install it with :TSInstall ${name}\n`,
      );
      continue;
    }
    const source = rewriteLuaMatch(paths.map((path) => readFileSync(path, "utf8")).join("\n"));
    let kept = source;
    if (!compiles(language, source)) {
      const good: string[] = [];
      for (const pattern of splitPatterns(source)) {
        const result = keep(language, pattern);
        if (result !== null) good.push(result);
        if (result === pattern) continue;
        const first = pattern
          .split("\n")
          .find((line) => line.trim() && !line.trim().startsWith(";"));
        const what = result === null ? "dropped" : "trimmed";
        process.stdout.write(`  ${name}: ${what} ${first?.trim() ?? "?"}\n`);
      }
      kept = good.join("");
    }
    const header = `; Generated by packages/web/scripts/nvim-highlights.ts from Neovim's queries. Do not edit.\n`;
    writeFileSync(join(out, `${name}.scm`), header + kept);
    process.stdout.write(`${name}: ${splitPatterns(kept).length} patterns\n`);
  }
}

/** Every `@capture` group's resolved colour and font style, plus `Normal`. */
function writeTheme(): void {
  const dump = join(out, "theme.json");
  const lua = `
    local groups = {}
    for _, name in ipairs(vim.fn.getcompletion("@", "highlight")) do
      if not name:match("^@lsp") then
        local hl = vim.api.nvim_get_hl(0, { name = name, link = false })
        if hl.fg then
          groups[name:sub(2)] = { fg = string.format("#%06x", hl.fg), italic = hl.italic or nil, bold = hl.bold or nil }
        end
      end
    end
    local normal = vim.api.nvim_get_hl(0, { name = "Normal", link = false })
    local theme = { name = vim.g.colors_name, fg = string.format("#%06x", normal.fg), groups = groups }
    vim.fn.writefile({ vim.json.encode(theme) }, "${dump}")
  `;
  const theme: unknown = JSON.parse(neovimLua(lua, dump));
  writeFileSync(dump, `${JSON.stringify(theme, null, 2)}\n`);
  process.stdout.write(`theme: ${dump}\n`);
}

mkdirSync(out, { recursive: true });
await writeQueries();
writeTheme();
