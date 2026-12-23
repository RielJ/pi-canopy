/** A fake `fetch` for the catalog tests: records each call and answers from a handler. */

type FetchCall = { readonly url: URL; readonly headers: Headers; readonly signal: unknown };

export type FakeFetch = {
  readonly fetch: typeof globalThis.fetch;
  readonly calls: FetchCall[];
};

export function fakeFetch(answer: (url: URL) => Response | Promise<Response>): FakeFetch {
  const calls: FetchCall[] = [];
  const answerCall = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, headers: new Headers(init?.headers), signal: init?.signal });
    return answer(url);
  };
  // Bun's `fetch` type has a `preconnect` of its own.
  return { fetch: Object.assign(answerCall, { preconnect: () => undefined }), calls };
}
