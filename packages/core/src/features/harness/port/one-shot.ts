import type { Result } from "./result";

/**
 * A bare completion (SC-2): the harness's small model, a system prompt and the input text. No
 * tools, extensions or skills load.
 */
export interface OneShotRequest {
  readonly system: string;
  readonly input: string;
  readonly signal: AbortSignal;
}

/**
 * Why a one-shot gave no text. Every reason means the caller keeps its fallback (SC-5); none is
 * thrown.
 */
export type OneShotFailure =
  | { readonly reason: "no_small_model" }
  | { readonly reason: "aborted" }
  | { readonly reason: "failed"; readonly message: string };

export type OneShotResult = Result<string, OneShotFailure>;
