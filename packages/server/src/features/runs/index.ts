/**
 * Runs (slice M1.6): discuss runs, their tools and prompt sections, `POST /threads/:id/messages`,
 * `POST /threads/:id/abort`, the first message of a new root, and run state for the thread
 * projection. List `createRunsFeature({ threads })` after the threads feature in `main.ts`.
 */
export { ASK_USER_TOOL_NAME } from "./ask-user";
export { CANOPY_CONTEXT_SECTION_KEY, type CanopyContextSibling } from "./canopy-context";
export {
  CANOPY_EXTENSION,
  createRunsFeature,
  DISCUSS_MAX_TURNS,
  type RunsFeatureOptions,
} from "./feature";
export * from "./tools";
