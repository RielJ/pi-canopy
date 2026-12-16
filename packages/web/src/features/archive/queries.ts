import { useQuery } from "@tanstack/react-query";
import { contractRequest } from "@/lib/api/client";

/**
 * The roots of the Durable trees archived read-only (option1-rewrite.md S45). The server archives
 * them once, at a start, so the set changes only across a restart: it is read once per page load.
 */
export function useArchivedRootIds(): ReadonlySet<string> {
  const { data } = useQuery({
    queryKey: ["archive", "roots"],
    queryFn: ({ signal }) => contractRequest("listArchivedRoots", { signal }),
    select: (response) => new Set(response.roots.map((root) => root.rootId)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  return data ?? EMPTY;
}

const EMPTY: ReadonlySet<string> = new Set();
