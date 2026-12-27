import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { msw } from "msw/vite";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import { scopeGuard } from "../../scripts/vitest-scope-guard";

/**
 * The pi-canopy server (spec §5.4). Proxied in dev so the session cookie stays same-origin. Dev
 * servers listen on 7421 (`just server`), so the released server on 7420 is never the target;
 * `$PI_CANOPY_PORT` picks another.
 */
const SERVER_ORIGIN = `http://127.0.0.1:${process.env["PI_CANOPY_PORT"] || "7421"}`;

/** Vite's default chunk-size warning threshold, in kB (1 kB = 1000 bytes, as Vite reports sizes). */
const CHUNK_LIMIT_KB = 500;

/** A module from `@shikijs/langs`: one TextMate grammar, loaded only when a fence in its language renders. */
const SHIKI_GRAMMAR = /[\\/]node_modules[\\/]@shikijs[\\/]langs[\\/]/;

/**
 * Vite's chunk-size warning with one exemption: a chunk holding only Shiki grammars. Each such chunk
 * is one upstream grammar file loaded on demand, and some cannot shrink below the limit
 * (`emacs-lisp.mjs` is 792 KB on its own). Every other chunk, the initial ones and each route chunk,
 * keeps the 500 kB limit. Vite's own check has no per-chunk exemption, so this plugin replaces it.
 */
function chunkSizeLimit(): Plugin {
  return {
    name: "pi-canopy:chunk-size-limit",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const kb = chunk.code.length / 1000;
        if (kb <= CHUNK_LIMIT_KB) continue;
        if (chunk.moduleIds.length > 0 && chunk.moduleIds.every((id) => SHIKI_GRAMMAR.test(id)))
          continue;
        this.warn(
          `${chunk.fileName} is ${kb.toFixed(2)} kB, over the ${CHUNK_LIMIT_KB} kB limit. Split it: lazy-load a route or add a codeSplitting group.`,
        );
      }
    },
  };
}

/**
 * The public demo is served at canopy.rielj.xyz/demo/, behind the docs site, so the demo build and
 * the demo dev server use `/demo/` as the base. Every other mode keeps `/`.
 */
function demoBase(): Plugin {
  return {
    name: "pi-canopy:demo-base",
    config: (_config, env) => (env.mode === "demo" ? { base: "/demo/" } : undefined),
  };
}

export default defineConfig({
  plugins: [
    demoBase(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // Serves mockServiceWorker.js for `VITE_MSW=1` in dev, and emits it only in the demo build.
    {
      ...msw({ mode: "worker-only" }),
      apply: (_config, env) => env.command === "serve" || env.mode === "demo",
    },
    chunkSizeLimit(),
    // Test runs only: stops a subagent that runs more than 30 test files.
    scopeGuard(),
  ],
  resolve: { tsconfigPaths: true },
  build: {
    // `chunkSizeLimit()` above owns the size check; this only turns off Vite's unscoped copy of it.
    chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Initial: react, vendor and the entry. Lazy: each route chunk, and the markdown stack the
          // thread route pulls in, split in two so each stays under the limit.
          groups: [
            {
              name: "react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor",
              tags: ["$initial"],
              test: /[\\/]node_modules[\\/]|vite\/preload-helper/,
              priority: 20,
            },
            {
              name: "streamdown-html",
              test: /[\\/]node_modules[\\/](parse5|entities)[\\/]/,
              priority: 11,
            },
            {
              name: "streamdown",
              test: /[\\/]node_modules[\\/](streamdown|marked|parse5|remend|micromark[^\\/]*|mdast-[^\\/]*|hast-[^\\/]*|unist-[^\\/]*|remark-[^\\/]*|rehype-[^\\/]*|unified|vfile[^\\/]*)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    // Next to the servers (7420 released, 7421 dev). Not Vite's 5173: other projects use it.
    port: 7422,
    // The server trusts only its own origin (better-auth and the WS upgrade check `Origin`).
    // The browser sends the Vite origin, so the dev proxy presents the server's. Dev only.
    proxy: {
      "/api": { target: SERVER_ORIGIN, headers: { origin: SERVER_ORIGIN } },
      // Pair a device asks its link's address which server answers.
      "/healthz": { target: SERVER_ORIGIN },
      "/ws": { target: SERVER_ORIGIN, ws: true, headers: { origin: SERVER_ORIGIN } },
    },
  },
  test: {
    // Not `forks`: vitest starts those with an API that Bun lacks.
    pool: "threads",
    // msw's Node build intercepts sockets, which Bun's native `fetch` never opens. On Bun use its
    // interceptor that wraps `fetch`; msw is inlined so the alias reaches its imports.
    ...(process.versions.bun === undefined
      ? {}
      : {
          alias: [
            { find: /^@mswjs\/interceptors\/fetch$/, replacement: "@mswjs/interceptors/fetch/web" },
          ],
          server: { deps: { inline: [/[\\/]msw[\\/]/] } },
        }),
    name: "web",
    include: ["src/**/*.test.{ts,tsx}"],
    // Timing budgets run only through `just bench` (root `vitest.bench.config.ts`), so a run in
    // this package under load cannot fail them. Same exclusion as the root config's BENCH_FILES.
    exclude: [...configDefaults.exclude, "**/*.bench.test.{ts,tsx}"],
    environment: "jsdom",
    // The offline guard first: no test reaches the network or a model.
    setupFiles: ["../../scripts/vitest-offline-guard.ts", "./src/test/setup.ts"],
    // Above the 5 s Testing Library wait (src/test/setup.ts), so a slow wait fails as a wait.
    testTimeout: 15_000,
  },
});
