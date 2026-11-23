import { API_BASE, ApiRequestError } from "@/lib/api";
import { z } from "zod";

// TODO(shared): replace both schemas with `FileViewSchema` and `ApiErrorSchema` from
// `@pi-canopy/shared` once the files contract (W10.7) is merged.

/** GET /threads/:id/files?path= (W10.7): a file read from the thread's tool directory. */
export const FileViewSchema = z.object({
  path: z.string(),
  content: z.string(),
  truncated: z.boolean(),
  binary: z.boolean(),
  size: z.int().min(0),
  source: z.enum(["worktree", "repo"]),
});
export type FileView = z.infer<typeof FileViewSchema>;

/** The error body of the files route: `ambiguous` lists the matching repo-relative paths. */
const FileErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    candidates: z.array(z.string()).optional(),
  }),
});

/** What the viewer shows for a path: the file, or why there is none. */
export type FileResult =
  | { readonly kind: "file"; readonly file: FileView }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "ambiguous"; readonly candidates: readonly string[] };

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Reads `path` as the thread's agent sees it. Not found, invalid and ambiguous are results the
 * viewer shows; any other failure (network, 401, 5xx) throws an `ApiRequestError`.
 */
export async function fetchFile({
  threadId,
  path,
  signal,
}: {
  threadId: string;
  path: string;
  signal?: AbortSignal;
}): Promise<FileResult> {
  const url = `${API_BASE}/threads/${encodeURIComponent(threadId)}/files?${new URLSearchParams({ path })}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError({
      kind: "network",
      message: error instanceof Error ? error.message : "Network error",
    });
  }
  const json = await readJson(response);

  if (response.ok) {
    const file = FileViewSchema.safeParse(json);
    if (file.success) return { kind: "file", file: file.data };
    throw new ApiRequestError({
      kind: "invalid_response",
      status: response.status,
      message: `Unexpected response from GET ${url}: ${file.error.message}`,
    });
  }

  const failure = FileErrorSchema.safeParse(json);
  if (failure.success) {
    const { code, message, candidates } = failure.data.error;
    if (response.status === 404 && code === "not_found") return { kind: "not_found", message };
    if (response.status === 400 && code === "invalid") return { kind: "invalid", message };
    if (response.status === 409 && code === "ambiguous") {
      return { kind: "ambiguous", candidates: candidates ?? [] };
    }
  }
  throw new ApiRequestError({
    kind: "http",
    status: response.status,
    message: failure.success ? failure.data.error.message : response.statusText,
  });
}
