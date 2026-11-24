/** A fake `fetch` for the catalog tests: records each call and answers from a handler. */

type FetchCall = { readonly url: URL; readonly headers: Headers; readonly signal: unknown };

export type FakeFetch = {
  readonly fetch: typeof globalThis.fetch;
  readonly calls: FetchCall[];
};

export function fakeFetch(answer: (url: URL) => Response | Promise<Response>): FakeFetch {
  const calls: FetchCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, headers: new Headers(init?.headers), signal: init?.signal });
    return answer(url);
  };
  return { fetch, calls };
}
