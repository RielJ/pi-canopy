import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GRAMMARS, type TreeSitterLanguage } from "../grammars";
import { createTreeSitterHighlighter } from "../highlighter";

/**
 * Opt-in check against the real Neovim: `NVIM_PARITY=1 pnpm exec vitest run nvim-parity`.
 *
 * Opens each sample in an embedded Neovim with the user's config, attaches as a UI the way a
 * terminal does, reads the colour of every drawn character off the redraw stream, and compares it
 * with what the browser highlighter paints. LSP and
 * the plugins that recolour text after tree-sitter (semantic tokens, todo-comments, dim) are off,
 * because the browser has none of them. Prints every mismatch, grouped. A language Neovim has no
 * highlights query for is skipped, since Neovim then draws it uncoloured.
 */
const enabled = process.env.NVIM_PARITY === "1";
const require = createRequire(import.meta.url);

const SAMPLES: ReadonlyArray<[file: string, language: TreeSitterLanguage]> = [
  ["../../../../mocks/big-files/scheduler.ts.txt", "typescript"],
  ["../../../../mocks/big-files/pipeline.py.txt", "python"],
  ["../../../../mocks/big-files/cache.go.txt", "go"],
];
const EXTENSIONS: Record<TreeSitterLanguage, string> = {
  typescript: "ts",
  tsx: "tsx",
  javascript: "js",
  python: "py",
  go: "go",
  rust: "rs",
  bash: "sh",
  json: "json",
  css: "css",
};
const WASM: Record<TreeSitterLanguage, string> = {
  typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
  tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript/tree-sitter-javascript.wasm",
  python: "tree-sitter-python/tree-sitter-python.wasm",
  go: "tree-sitter-go/tree-sitter-go.wasm",
  rust: "tree-sitter-rust/tree-sitter-rust.wasm",
  bash: "tree-sitter-bash/tree-sitter-bash.wasm",
  json: "tree-sitter-json/tree-sitter-json.wasm",
  css: "tree-sitter-css/tree-sitter-css.wasm",
};

/** Lua that turns off what recolours text after tree-sitter and fills the screen with code. */
const SETUP = `
vim.g._ts_force_sync_parsing = true
for _, client in ipairs(vim.lsp.get_clients()) do client:stop(true) end
vim.api.nvim_create_autocmd("LspAttach", { callback = function(args)
  local client = vim.lsp.get_client_by_id(args.data.client_id)
  if client then client:stop(true) end
end })
pcall(function() require("smear_cursor").enabled = false end)
pcall(vim.cmd, "TSContextDisable")
pcall(vim.cmd, "TodoDisable")
pcall(vim.cmd, "NoMatchParen")
pcall(function() require("ibl").setup_buffer(0, { enabled = false }) end)
vim.diagnostic.enable(false)
vim.o.showtabline = 0
vim.o.laststatus = 0
vim.o.scrolloff = 0
vim.wo.wrap = false
vim.wo.number = false
vim.wo.relativenumber = false
vim.wo.signcolumn = "no"
vim.wo.foldenable = false
vim.wo.conceallevel = 0
vim.wo.list = false
vim.wo.cursorline = false
vim.wo.statuscolumn = ""
vim.wo.winbar = ""
local lang = vim.treesitter.language.get_lang(vim.bo.filetype)
if not lang or not pcall(vim.treesitter.query.get, lang, "highlights") or not vim.treesitter.query.get(lang, "highlights") then
  return { 0, false }
end
vim.treesitter.start(0)
vim.treesitter.get_parser(0):parse(true)
return { vim.api.nvim_buf_line_count(0), true }
`;

/** Lua: scroll so line \`top\` is first, redraw, and return each line's characters' screen cells. */
const PAGE = `
local top = ...
local win = vim.api.nvim_get_current_win()
for _, other in ipairs(vim.api.nvim_list_wins()) do
  if vim.api.nvim_win_get_config(other).relative ~= "" then pcall(vim.api.nvim_win_close, other, true) end
end
vim.fn.winrestview({ topline = top, lnum = top, col = 0 })
vim.cmd("redraw!")
local rows = {}
local last = math.min(top + vim.api.nvim_win_get_height(win) - 1, vim.api.nvim_buf_line_count(0))
for lnum = top, last do
  local line = vim.api.nvim_buf_get_lines(0, lnum - 1, lnum, false)[1]
  local cells = {}
  local col = 1
  while col <= #line do
    local byte = line:byte(col)
    local width = byte < 0x80 and 1 or byte < 0xE0 and 2 or byte < 0xF0 and 3 or 4
    if byte ~= 32 and byte ~= 9 then
      local pos = vim.fn.screenpos(win, lnum, col)
      if pos.row > 0 then table.insert(cells, { col - 1, pos.row - 1, pos.col - 1 }) end
    end
    col = col + width
  end
  rows[#rows + 1] = { lnum, cells }
end
return rows
`;

type Cell = [byteColumn: number, colour: number, italic: boolean];

/** What an attached UI sees: the screen grid and the highlight each cell uses. */
class Screen {
  private cells: number[][] = [];
  private readonly attrs = new Map<number, { foreground?: number; italic?: boolean }>();
  private defaultForeground = -1;
  flushes = 0;

  apply(events: unknown[]): void {
    for (const event of events) {
      if (!Array.isArray(event)) continue;
      const [name, ...calls] = event as [string, ...unknown[][]];
      for (const args of calls) this.handle(name, args);
    }
  }

  private handle(name: string, args: unknown[]): void {
    if (name === "flush") this.flushes++;
    else if (name === "default_colors_set") this.defaultForeground = Number(args[0]);
    else if (name === "hl_attr_define") this.attrs.set(Number(args[0]), args[1] as never);
    else if (name === "grid_resize")
      this.cells = Array.from({ length: Number(args[2]) }, () =>
        Array<number>(Number(args[1])).fill(0),
      );
    else if (name === "grid_clear") for (const row of this.cells) row.fill(0);
    else if (name === "grid_line") this.line(args);
    else if (name === "grid_scroll") this.scroll(args.map(Number));
  }

  private line(args: unknown[]): void {
    const row = this.cells[Number(args[1])];
    if (row === undefined) return;
    let column = Number(args[2]);
    let hl = 0;
    for (const cell of args[3] as unknown[][]) {
      if (cell[1] !== undefined) hl = Number(cell[1]);
      const repeat = cell[2] === undefined ? 1 : Number(cell[2]);
      for (let index = 0; index < repeat; index++) row[column++] = hl;
    }
  }

  private scroll([, top = 0, bottom = 0, left = 0, right = 0, rows = 0]: number[]): void {
    const copy = this.cells.map((row) => [...row]);
    for (let row = top; row < bottom; row++) {
      const from = row + rows;
      if (from < top || from >= bottom) continue;
      for (let column = left; column < right; column++) {
        const target = this.cells[row];
        if (target) target[column] = copy[from]?.[column] ?? 0;
      }
    }
  }

  colourAt(row: number, column: number): [colour: number, italic: boolean] {
    const attr = this.attrs.get(this.cells[row]?.[column] ?? 0) ?? {};
    return [attr.foreground ?? this.defaultForeground, attr.italic === true];
  }
}

/** Each line's cells as Neovim draws them, or null when Neovim has no highlights for the language. */
async function neovimColours(code: string, extension: string): Promise<Cell[][] | null> {
  const { attach } = await import("neovim");
  const dir = mkdtempSync(join(tmpdir(), "nvim-parity-"));
  const proc = spawn("nvim", ["--embed"], { cwd: dir });
  const nvim = attach({ proc });
  const screen = new Screen();
  nvim.on("notification", (method: string, events: unknown[]) => {
    if (method === "redraw") screen.apply(events);
  });
  try {
    const file = join(dir, `sample.${extension}`);
    writeFileSync(file, code);
    await nvim.uiAttach(400, 200, { ext_linegrid: true, rgb: true });
    await nvim.command(`edit ${file}`);
    const [lineCount, parsed] = (await nvim.lua(SETUP)) as [number, boolean];
    if (!parsed) return null;
    const result: Cell[][] = [];
    for (let top = 1; top <= lineCount;) {
      const before = screen.flushes;
      const rows = (await nvim.lua(PAGE, [top])) as Array<
        [number, Array<[number, number, number]>]
      >;
      await until(() => screen.flushes > before);
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const [lnum, cells] of rows) {
        result[lnum - 1] = cells.map(([byte, row, column]) => [
          byte,
          ...screen.colourAt(row, column),
        ]);
      }
      top += Math.max(rows.length, 1);
    }
    return result;
  } finally {
    nvim.quit();
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function until(done: () => boolean): Promise<void> {
  for (let waited = 0; !done(); waited += 10) {
    if (waited > 5000) throw new Error("Neovim never flushed a redraw");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const highlighter = createTreeSitterHighlighter({
  init: async () => {
    const module = await import("web-tree-sitter");
    await module.Parser.init();
    return module;
  },
  grammars: Object.fromEntries(
    Object.entries(GRAMMARS).map(([language, grammar]) => [
      language,
      {
        ...grammar,
        wasm: async () =>
          new Uint8Array(readFileSync(require.resolve(WASM[language as TreeSitterLanguage]))),
      },
    ]),
  ) as typeof GRAMMARS,
});

/** The browser's colour per line and byte column, the way Neovim addresses characters. */
async function browserColours(code: string, language: TreeSitterLanguage) {
  await highlighter.ready(language);
  const result = highlighter.highlightNow(code, language);
  if (result === null) throw new Error(`${language} did not load`);
  return result.tokens.map((row) => {
    const byColumn = new Map<number, { colour: string; italic: boolean; text: string }>();
    let column = 0;
    for (const token of row) {
      for (const char of token.content) {
        byColumn.set(column, {
          colour: token.color ?? "",
          italic: token.htmlStyle?.["font-style"] === "italic",
          text: char,
        });
        column += Buffer.byteLength(char);
      }
    }
    return byColumn;
  });
}

const hex = (colour: number) => (colour < 0 ? "none" : `#${colour.toString(16).padStart(6, "0")}`);

describe.runIf(enabled)("Neovim parity", () => {
  it.for(SAMPLES)(
    "%s matches Neovim character for character",
    { timeout: 120_000 },
    async ([file, language], { skip }) => {
      const code = readFileSync(new URL(file, import.meta.url), "utf8");
      const nvim = await neovimColours(code, EXTENSIONS[language]);
      if (nvim === null)
        return skip(`Neovim has no ${language} highlights query; run :TSInstall ${language}`);
      const ours = await browserColours(code, language);
      const lines = code.split("\n");
      let total = 0;
      const mismatches = new Map<string, string[]>();
      nvim.forEach((row, index) => {
        for (const [column, colour, italic] of row ?? []) {
          const mine = ours[index]?.get(column);
          if (mine === undefined) continue;
          total++;
          if (mine.colour === hex(colour) && mine.italic === italic) continue;
          const word = /[\w$]+|./u.exec(lines[index]?.slice(column) ?? "")?.[0] ?? mine.text;
          const key = `nvim ${hex(colour)}${italic ? " italic" : ""} / ours ${mine.colour}${mine.italic ? " italic" : ""}`;
          const examples = mismatches.get(key) ?? [];
          if (examples.length < 6 && !examples.includes(word))
            examples.push(`${word}@${index + 1}`);
          mismatches.set(key, examples);
        }
      });
      const wrong = [...mismatches.keys()].length;
      process.stdout.write(
        `\n${file}: ${total} characters, ${wrong} mismatch kinds\n${[...mismatches]
          .map(([key, examples]) => `  ${key}: ${examples.join(" ")}`)
          .join("\n")}\n`,
      );
      expect(total).toBeGreaterThan(1000);
      expect([...mismatches.keys()]).toEqual([]);
    },
  );
});
