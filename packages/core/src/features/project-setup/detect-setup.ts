/**
 * What core proposes for a project's checks and worktree setup (PS-4, PS-5), read from the files in
 * its root: recipes, package scripts, lockfiles and ignored env files. Nothing here runs a command
 * of the project.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DetectedSetupValue } from "@pi-canopy/shared/project-setup/project-setup";
import { z } from "zod";
import { runGit } from "@/lib/git/run-git";

type CheckField = "test" | "lint" | "typecheck";
type Found = Partial<Record<CheckField, DetectedSetupValue>>;

const CHECK_FIELDS = ["test", "lint", "typecheck"] as const satisfies readonly CheckField[];

/** The names a recipe or script of each check goes by, the first one present wins. */
const NAMES: Readonly<Record<CheckField, readonly string[]>> = {
  test: ["test"],
  lint: ["lint"],
  typecheck: ["typecheck", "type-check", "check-types", "check:types", "tsc"],
};

const LOCKFILES = [
  { file: "bun.lock", install: "bun install --frozen-lockfile", run: "bun run" },
  { file: "bun.lockb", install: "bun install --frozen-lockfile", run: "bun run" },
  { file: "pnpm-lock.yaml", install: "pnpm install --frozen-lockfile", run: "pnpm run" },
  { file: "yarn.lock", install: "yarn install", run: "yarn run" },
  { file: "package-lock.json", install: "npm ci", run: "npm run" },
  { file: "uv.lock", install: "uv sync", run: undefined },
] as const;

/** Toolchains whose commands are the same in every project. */
const TOOLCHAINS: readonly { file: string; commands: Partial<Record<CheckField, string>> }[] = [
  {
    file: "Cargo.toml",
    commands: { test: "cargo test", lint: "cargo clippy", typecheck: "cargo check" },
  },
  { file: "go.mod", commands: { test: "go test ./...", lint: "go vet ./..." } },
];

/** What `npm init` writes. */
const NO_TEST = /no test specified/;
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const MAX_COPY_FILES = 20;

const PackageSchema = z.object({ scripts: z.record(z.string(), z.string()).optional() });

const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

/** `just <name>` or `make <name>` for each check with a recipe in `text`. */
function fromRecipes({
  text,
  file,
  tool,
}: {
  text: string;
  file: string;
  tool: "just" | "make";
}): Found {
  const found: Found = {};
  for (const field of CHECK_FIELDS) {
    for (const name of NAMES[field]) {
      // `name args:` at the start of a line; `:=` is an assignment.
      const recipe = new RegExp(`^@?${name}(?=[\\s:])[^:=\\n]*:(?!=)`, "m").exec(text);
      if (recipe === null) continue;
      const source = `${file}:${lineAt(text, recipe.index)}`;
      found[field] = { field, value: `${tool} ${name}`, source };
      break;
    }
  }
  return found;
}

function fromPackage({ text, run }: { text: string; run: string }): Found {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  const scripts = PackageSchema.safeParse(json).data?.scripts ?? {};
  const start = Math.max(0, text.indexOf('"scripts"'));
  const found: Found = {};
  for (const field of CHECK_FIELDS) {
    const name = NAMES[field].find(
      (candidate) => scripts[candidate] !== undefined && !NO_TEST.test(scripts[candidate]),
    );
    if (name === undefined) continue;
    const at = text.indexOf(`"${name}"`, start);
    const source = at === -1 ? "package.json" : `package.json:${lineAt(text, at)}`;
    found[field] = { field, value: `${run} ${name}`, source };
  }
  return found;
}

/** Ignored env files of the checkout, outside folders that are ignored as a whole. */
async function envFiles(repo: string): Promise<DetectedSetupValue[]> {
  const listed = await runGit({
    cwd: repo,
    args: ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
  });
  if (listed.kind !== "ok") return [];
  return listed.stdout
    .split("\0")
    .filter((file) => ENV_FILE.test(file))
    .slice(0, MAX_COPY_FILES)
    .map((value) => ({ field: "copyFile", value, source: "ignored by git" }));
}

export async function detectSetup(repo: string): Promise<DetectedSetupValue[]> {
  const read = (file: string): Promise<string | undefined> =>
    readFile(join(repo, file), "utf8").catch(() => undefined);
  const present = async <T extends { readonly file: string }>(
    entries: readonly T[],
  ): Promise<T | undefined> => {
    const texts = await Promise.all(entries.map((entry) => read(entry.file)));
    return entries.find((_, index) => texts[index] !== undefined);
  };
  const [justfile, packageJson, makefile, lockfile, toolchain, copyFiles] = await Promise.all([
    read("justfile"),
    read("package.json"),
    read("Makefile"),
    present(LOCKFILES),
    present(TOOLCHAINS),
    envFiles(repo),
  ]);

  const fromToolchain: Found = {};
  for (const field of CHECK_FIELDS) {
    const value = toolchain?.commands[field];
    if (toolchain !== undefined && value !== undefined) {
      fromToolchain[field] = { field, value, source: toolchain.file };
    }
  }
  // A recipe usually wraps the script, so the later ones win.
  const checks: Found = {
    ...fromToolchain,
    ...(makefile === undefined
      ? {}
      : fromRecipes({ text: makefile, file: "Makefile", tool: "make" })),
    ...(packageJson === undefined
      ? {}
      : fromPackage({ text: packageJson, run: lockfile?.run ?? "npm run" })),
    ...(justfile === undefined
      ? {}
      : fromRecipes({ text: justfile, file: "justfile", tool: "just" })),
  };
  return [
    ...CHECK_FIELDS.flatMap((field) => checks[field] ?? []),
    ...(lockfile === undefined
      ? []
      : [{ field: "install" as const, value: lockfile.install, source: lockfile.file }]),
    ...copyFiles,
  ];
}
