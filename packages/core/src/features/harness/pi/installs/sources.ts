/**
 * FR-7: the pasted or picked install source. Accepted forms:
 *
 * - `owner/repo` and `owner/repo/skill` (GitHub shorthand; `skill` picks one skill by name);
 * - `https://github.com/owner/repo[.git]` and `https://github.com/owner/repo/tree/<ref>/<path>`;
 * - `npm:<name>[@<version>]`.
 *
 * Anything else is a `bad_request` naming these forms. A ref that contains `/` cannot be told
 * apart from the path in a tree URL; the first segment after `tree/` is taken as the ref.
 */
import { InstallError } from "./installer";

export const SOURCE_FORMS =
  "Use owner/repo, owner/repo/skill, https://github.com/owner/repo[/tree/<ref>/<path>], or npm:<name>[@<version>]";

export type GitHubSource = {
  readonly kind: "github";
  readonly owner: string;
  readonly repo: string;
  /** Branch, tag or commit from a tree URL. Undefined: the default branch. */
  readonly ref?: string;
  /** `/`-separated folder inside the repo from a tree URL. */
  readonly subpath?: string;
  /** One skill by name, from `owner/repo/skill`. */
  readonly skill?: string;
};

export type NpmSource = {
  readonly kind: "npm";
  readonly name: string;
  readonly version?: string;
};

export type ParsedSource = GitHubSource | NpmSource;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SEGMENT = /^[A-Za-z0-9._-]{1,200}$/;
const REF = /^[A-Za-z0-9._-]{1,200}$/;
const NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const NPM_VERSION = /^[A-Za-z0-9.+_~^<>=|*-]{1,100}$/;

function invalid(): InstallError {
  return new InstallError({ code: "bad_request", message: `Unknown source. ${SOURCE_FORMS}.` });
}

/** A path segment that cannot climb out of its folder. */
function isSafeSegment(segment: string): boolean {
  return SEGMENT.test(segment) && segment !== "." && segment !== "..";
}

function repoName(raw: string): string | undefined {
  const repo = raw.endsWith(".git") ? raw.slice(0, -4) : raw;
  return REPO.test(repo) && repo !== "." && repo !== ".." ? repo : undefined;
}

function parseNpm(spec: string): NpmSource {
  const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
  const name = at === -1 ? spec : spec.slice(0, at);
  const version = at === -1 ? undefined : spec.slice(at + 1);
  if (!NPM_NAME.test(name) || name.length > 214) throw invalid();
  if (version === undefined) return { kind: "npm", name };
  if (!NPM_VERSION.test(version)) throw invalid();
  return { kind: "npm", name, version };
}

/** The path segments of a plain `https://github.com/…` URL; throws for anything else. */
function gitHubPathParts(input: string): string[] {
  // `URL` resolves `..` and `%2e%2e` away; refuse them before it can.
  if (input.includes("%") || input.includes("\\") || input.split("/").includes("..")) {
    throw invalid();
  }
  const url = URL.parse(input);
  const plain =
    url !== null &&
    url.protocol === "https:" &&
    url.hostname === "github.com" &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.port === "";
  if (!plain) throw invalid();
  return url.pathname.split("/").filter((part) => part !== "");
}

function parseGitHubUrl(input: string): GitHubSource {
  const parts = gitHubPathParts(input);
  const [owner, rawRepo, tree, ref, ...path] = parts;
  const repo = rawRepo === undefined ? undefined : repoName(rawRepo);
  if (owner === undefined || !OWNER.test(owner) || repo === undefined) throw invalid();
  if (tree === undefined) return { kind: "github", owner, repo };
  if (tree !== "tree" || ref === undefined || !REF.test(ref) || ref.startsWith(".")) {
    throw invalid();
  }
  if (!path.every(isSafeSegment)) throw invalid();
  return path.length === 0
    ? { kind: "github", owner, repo, ref }
    : { kind: "github", owner, repo, ref, subpath: path.join("/") };
}

/** Parse one source string; throws `InstallError` `bad_request` for anything not in FR-7. */
export function parseInstallSource(raw: string): ParsedSource {
  const input = raw.trim();
  if (input.startsWith("npm:")) return parseNpm(input.slice(4));
  if (input.startsWith("https://")) return parseGitHubUrl(input);
  const parts = input.split("/");
  if (parts.length !== 2 && parts.length !== 3) throw invalid();
  const [owner, rawRepo, skill] = parts;
  const repo = rawRepo === undefined ? undefined : repoName(rawRepo);
  if (owner === undefined || !OWNER.test(owner) || repo === undefined) throw invalid();
  if (skill === undefined) return { kind: "github", owner, repo };
  if (!isSafeSegment(skill)) throw invalid();
  return { kind: "github", owner, repo, skill };
}
