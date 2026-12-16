import type { UpdateCommit, UpdateStatus } from "@pi-canopy/shared/contract/devices/server-update";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";

/** The release the mock server runs, and the newer local `main` an update builds. */
const RUNNING_SHA = "79027907c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6";
const MAIN: UpdateCommit = {
  sha: "0f3131e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1",
  subject: "feat(web): outside-read approval card",
  committedAt: new Date(Date.now() - 40 * 60_000).toISOString(),
};

export interface UpdateMockState {
  status: UpdateStatus;
  /** How long `building`, then `restarting`, lasts before the next step. */
  stepMs: number;
  /** Every valid `POST /api/server/update` `requestId`, in order. */
  requests: string[];
}

export interface UpdateMockOptions {
  /** `GET /api/server/update`. Default: available, 3 commits behind, idle. */
  status?: UpdateStatus;
  /** Default 4 s, so the dev app shows each state for a moment. */
  stepMs?: number;
}

export function updateMockState(options: UpdateMockOptions = {}): UpdateMockState {
  return {
    status: options.status ?? {
      available: true,
      state: "idle",
      running: RUNNING_SHA,
      latest: MAIN,
      behind: 3,
    },
    stepMs: options.stepMs ?? 4_000,
    requests: [],
  };
}

/**
 * `GET`/`POST /api/server/update`. A POST walks the states on a timer, as the server does:
 * `building` for `stepMs`, then `restarting` for `stepMs`, then the new release runs (`idle`,
 * nothing behind) and `onSwap` gets its sha, so `/api/status` shows it.
 */
export function updateHandlers({
  state,
  onSwap,
}: {
  state: UpdateMockState;
  onSwap: (sha: string) => void;
}): AnyHandler[] {
  return [
    mockContractRoute("updateStatus", () => state.status),
    mockContractRoute("startUpdate", ({ body }) => {
      const current = state.status;
      if (!current.available) {
        return mockError({ status: 409, code: "update_unavailable", message: current.reason });
      }
      if (current.state === "building" || current.state === "restarting") {
        return mockError({
          status: 409,
          code: "update_running",
          message: "An update is already building or restarting.",
        });
      }
      state.requests.push(body.requestId);
      const base = {
        available: true,
        running: current.running,
        latest: current.latest,
        behind: current.behind,
      } as const;
      const job = { target: current.latest.sha, startedAt: new Date().toISOString() };
      state.status = { ...base, state: "building", ...job };
      setTimeout(() => {
        state.status = { ...base, state: "restarting", ...job };
        setTimeout(() => {
          state.status = { ...base, state: "idle", running: job.target, behind: 0 };
          onSwap(job.target);
        }, state.stepMs);
      }, state.stepMs);
      return state.status;
    }),
  ];
}
