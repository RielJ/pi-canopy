import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { IS_DEMO } from "@/app/demo-banner";
import "@/app/index.css";

/**
 * `just mock` (`VITE_MSW=1`) serves the API from msw handlers. `just demo-build` (`--mode demo`)
 * bakes the same mocks into a static build for the public demo; a normal build drops them.
 */
async function enableMocks(): Promise<void> {
  const mockable = import.meta.env.DEV || import.meta.env.MODE === "demo";
  if (!mockable || import.meta.env.VITE_MSW !== "1") return;
  const { startMockWorker } = await import("@/mocks/browser");
  await startMockWorker();
}

// A tab left open over an update asks for a lazy chunk the new build no longer has. Load the page
// again, but not twice in a row: a chunk that is really broken must show its error.
const RELOADED_AT = "canopy.reloaded-for-chunk";
window.addEventListener("vite:preloadError", (event) => {
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < 10_000) return;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
const root = rootElement;
// The demo banner makes the app header taller; `:root[data-demo]` in index.css accounts for it.
if (IS_DEMO) document.documentElement.dataset.demo = "";

void enableMocks().then(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
