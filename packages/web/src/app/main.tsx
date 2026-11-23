import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import "@/app/index.css";

/** `just mock` (`VITE_MSW=1`) serves the API from msw handlers (the server API is not live yet). */
async function enableMocks(): Promise<void> {
  if (!import.meta.env.DEV || import.meta.env.VITE_MSW !== "1") return;
  const { startMockWorker } = await import("@/mocks/browser");
  await startMockWorker();
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
const root = rootElement;

void enableMocks().then(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
