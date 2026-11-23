import type { BranchDetails } from "@/features/threads";

/**
 * MOCK ONLY: branch meta and Summary lines for the sample fork groups, so `just mock` shows the
 * reference card layout. The contract has no such fields yet; see `setMockBranchDetails`.
 */
export const sampleBranchDetails: Readonly<Record<string, BranchDetails>> = {
  "t-router": {
    touched: [
      "packages/web/src/app/router.tsx",
      "packages/web/src/app/app-shell.tsx",
      "packages/web/src/app/chats-route.tsx",
      "packages/web/src/app/graph-route.tsx",
      "packages/web/vite.config.ts",
    ],
    summary:
      "Picked TanStack Router: typed params, search state and loaders without a framework. React Router stays an option if we ever need its data APIs.",
  },
  "t-auth": {
    waitsOn: ["t-router"],
    touched: [
      "packages/server/src/features/auth/session.ts",
      "packages/server/src/features/auth/one-time-token.ts",
    ],
  },
  "t-build-list": {
    waitsOn: ["t-router", "t-theme"],
  },
  "t-theme": {
    touched: ["packages/web/src/app/index.css"],
    summary: "Dark tokens live in index.css under .dark; body and muted text both pass AA.",
  },
};
