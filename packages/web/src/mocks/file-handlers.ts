import type { FileView } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { mockContractRoute, mockError } from "./mock-route";
import { POLYGLOT_FILES } from "./polyglot-mock";

/** Where the dev mock pretends every thread's checkout lives (absolute paths resolve under it). */
export const MOCK_REPO_DIR = "/Users/dev/code/pi-canopy";

/** What the server sends at most; a longer file comes back cut, with `truncated`. */
const MAX_CONTENT_BYTES = 512 * 1024;

const SEXP = (name: string) =>
  [
    `;; ${name}`,
    "(module ship.std",
    "  (import core)",
    "",
    "  (defn singleton [k v]",
    "    ;; one entry",
    "    (put_kv (empty) k v))",
    "",
    "  (defn from_sorted_trusted [pairs]",
    "    (reduce put_kv (empty) pairs))",
    "",
    "  (defn union_right [a b]",
    "    (reduce put_kv a (entries b)))",
    "",
    "  (impl Display Map",
    '    (fn show [m] (str "%{" (join ", " (entries m)) "}")))',
    "",
    "  (impl Inspect Map",
    "    (fn inspect [m] (show m))))",
  ].join("\n");

const BUILD_LOG = Array.from(
  { length: 30_000 },
  (_, i) => `[build] ${String(i + 1).padStart(5, "0")} compiled packages/web/src/module-${i}.ts`,
).join("\n");

/** Colour bars as a small PNG, so the file viewer's image preview has something to show. */
const LOGO =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACHCAIAAACnEEO8AAACE0lEQVR42u3UMQ2AUBAFwV8igCAGW7TowQANmkgQQIeODZOsgCvm3Xi3Jde+Prnm68h1n1OuATTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAA50FXTy6iKM4wuKzAxpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhrov4L+AFbYTfx0BliaAAAAAElFTkSuQmCC";

type BinaryFile = { binary: number; image?: { mimeType: string; data: string } };

/** The mock repo: repo-relative path → content, or `binary` with its size (and image bytes). */
const FILES: Record<string, string | BinaryFile> = {
  "README.md": "# pi-canopy\n\nRun `just dev` to start the server and the web app.\n",
  "packages/server/src/features/auth/auth.ts": [
    'import { betterAuth } from "better-auth";',
    'import { oneTimeToken } from "better-auth/plugins";',
    "",
    "export const auth = betterAuth({",
    "  plugins: [oneTimeToken()],",
    "  advanced: {",
    '    cookiePrefix: "canopy",',
    "  },",
    "});",
  ].join("\n"),
  "packages/server/src/index.ts": 'export { auth } from "./features/auth/auth";\n',
  "packages/web/src/features/files/index.ts": 'export { FileLink } from "./file-link";\n',
  "packages/web/src/app/index.css": [
    '@import "tailwindcss";',
    "",
    ":root {",
    "  --radius: 0.625rem;",
    "}",
    "",
    ".dark {",
    "  --background: oklch(0.145 0 0);",
    "  --foreground: oklch(0.93 0.005 60);",
    "  --primary: oklch(0.72 0.17 45);",
    "}",
  ].join("\n"),
  "crates/ship/std/01-core.sexp": SEXP("01-core"),
  "crates/ship/std/11-map.sexp": SEXP("11-map"),
  "crates/ship/std/12-set.sexp": SEXP("12-set"),
  "crates/ship/tests/language/maps/02-words.sexp": SEXP("maps/02-words"),
  "crates/ship/tests/language/maps/15-literals.sexp": SEXP("maps/15-literals"),
  "crates/ship/tests/surface.rs": [
    "#[test]",
    "fn map_and_set_literals_render_with_percent_braces_and_round_trip() {",
    '    let source = "%{1 => 2}";',
    "    assert_eq!(render(&parse(source)), source);",
    "}",
  ].join("\n"),
  "crates/ship-lsp/tests/lsp.rs": [
    "#[test]",
    "fn lsp_fixture_stale_tasks_layout() {",
    '    let fixture = fixture("apps/tasks/03-cli.sexp");',
    "    assert!(fixture.exists());",
    "}",
  ].join("\n"),
  "apps/tasks/03-cli.sexp": SEXP("03-cli"),
  "tasks/questions/6df2-maps-and-sets.md": [
    "# Maps and sets",
    "",
    "## Open",
    "",
    "- Map pattern matching in `match`: scoped to its sibling branch.",
    "- Should `%{}` print for an empty set?",
  ].join("\n"),
  "logs/build.log": BUILD_LOG,
  "assets/logo.png": { binary: 588, image: { mimeType: "image/png", data: LOGO } },
  ...POLYGLOT_FILES,
};

/** `.git` is never shown (spec W10.7). */
function isProtected(path: string): boolean {
  return path.split("/").includes(".git");
}

/** Files that may hold secrets, at any depth (spec §8): the viewer hides them with a 403. */
const SECRET_NAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|id_(?!.*\.pub$).*)$/;

function isSecret(path: string): boolean {
  return SECRET_NAME.test(path.split("/").at(-1) ?? "");
}

/**
 * Where a mock thread's files come from (default `worktree`). The Done `t-theme` lost its branch,
 * so it reads the root's checkout and the viewer says so; the archived `t-old` reads its branch.
 */
const SOURCES: Record<string, FileView["source"]> = {
  "t-theme": "root",
  "t-old": "branch",
};

type Resolved =
  | { kind: "file"; path: string }
  | { kind: "invalid"; message: string }
  | { kind: "secret" }
  | { kind: "not_found" }
  | { kind: "ambiguous"; candidates: string[] };

/** The server's lookup, simplified: exact, then absolute under the repo, then a unique suffix. */
function resolve(raw: string): Resolved {
  let path = raw;
  if (path.startsWith("/")) {
    if (!path.startsWith(`${MOCK_REPO_DIR}/`)) {
      return { kind: "invalid", message: "The path is outside the thread's directory." };
    }
    path = path.slice(MOCK_REPO_DIR.length + 1);
  }
  if (path.split("/").includes("..")) {
    return { kind: "invalid", message: "The path is outside the thread's directory." };
  }
  if (isProtected(path)) return { kind: "invalid", message: "This file is never shown." };
  if (isSecret(path)) return { kind: "secret" };
  if (Object.hasOwn(FILES, path)) return { kind: "file", path };
  const candidates = Object.keys(FILES).filter((known) => known.endsWith(`/${path}`));
  if (candidates.length === 1) return { kind: "file", path: candidates[0]! };
  if (candidates.length > 1) return { kind: "ambiguous", candidates };
  return { kind: "not_found" };
}

/** Byte length of `text` as UTF-8. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** `GET /api/threads/:id/files` for the dev mock (spec W10.7), serving `FILES` for every thread. */
export function fileHandlers() {
  return [
    mockContractRoute("file", ({ params, query }) => {
      const raw = query.path;
      const resolved = resolve(raw);
      switch (resolved.kind) {
        case "invalid":
          return mockError({ status: 400, code: "invalid", message: resolved.message });
        case "secret":
          return mockError({ status: 403, code: "secret", message: `${raw} may contain secrets.` });
        case "not_found":
          return mockError({ status: 404, code: "not_found", message: `No file matches ${raw}.` });
        case "ambiguous":
          return mockError({
            status: 409,
            code: "ambiguous",
            message: `${resolved.candidates.length} files match ${raw}.`,
            candidates: resolved.candidates,
          });
        case "file": {
          const entry = FILES[resolved.path]!;
          const base = { path: resolved.path, source: SOURCES[params.id] ?? "worktree" };
          if (typeof entry !== "string") {
            return {
              ...base,
              content: "",
              truncated: false,
              binary: true,
              size: entry.binary,
              ...(entry.image === undefined ? {} : { image: entry.image }),
            };
          }
          const size = byteLength(entry);
          const truncated = size > MAX_CONTENT_BYTES;
          return {
            ...base,
            content: truncated ? entry.slice(0, MAX_CONTENT_BYTES) : entry,
            truncated,
            binary: false,
            size,
          };
        }
        default: {
          const unreachable: never = resolved;
          return unreachable;
        }
      }
    }),
  ];
}
