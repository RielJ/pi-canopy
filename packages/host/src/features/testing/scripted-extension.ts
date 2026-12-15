/**
 * The scripted model as a user extension file, for tests that spawn a real host process: put
 * `export { default } from "<this file>"` in the test agent dir's `extensions/`. Every request
 * answers `ok`, so sessions on `SCRIPTED_MODEL_REF` run offline.
 */
import { ScriptedProvider } from "./scripted-provider";

export default new ScriptedProvider().factory;
