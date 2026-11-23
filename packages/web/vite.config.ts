import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { msw } from "msw/vite";
import { defineConfig } from "vitest/config";

/** The pi-canopy server (spec §5.4). Proxied in dev so the session cookie stays same-origin. */
const SERVER_ORIGIN = "http://127.0.0.1:7420";

export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // Serves mockServiceWorker.js for `VITE_MSW=1` in dev only; never part of the build.
    { ...msw({ mode: "worker-only" }), apply: "serve" },
  ],
  resolve: { tsconfigPaths: true },
  server: {
    host: "127.0.0.1",
    // The server trusts only its own origin (better-auth and the WS upgrade check `Origin`).
    // The browser sends the Vite origin, so the dev proxy presents the server's. Dev only.
    proxy: {
      "/api": { target: SERVER_ORIGIN, headers: { origin: SERVER_ORIGIN } },
      "/ws": { target: SERVER_ORIGIN, ws: true, headers: { origin: SERVER_ORIGIN } },
    },
  },
  test: {
    name: "web",
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
  },
});
