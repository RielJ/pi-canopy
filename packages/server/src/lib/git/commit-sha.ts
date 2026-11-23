/** A full 40- or 64-hex object id. Branded so a ref name cannot be passed where a fixed commit is required. */
export type CommitSha = string & { readonly __brand: "CommitSha" };

export function isCommitSha(input: string): input is CommitSha {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input);
}
